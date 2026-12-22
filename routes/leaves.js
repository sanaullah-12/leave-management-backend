const express = require("express");
const {
  authenticateToken,
  authorizeRoles,
  checkCompanyAccess,
} = require("../middleware/auth");
const Leave = require("../models/Leave");
const User = require("../models/User");
const {
  notifyLeaveRequest,
  notifyLeaveApproval,
  notifyLeaveRejection,
  createNotification,
} = require("../utils/notifications");
const SocketService = require("../socket/socketService");
const {
  sendLeaveRequestNotification,
  sendLeaveStatusNotification,
} = require("../utils/email");
const { validateStartDate } = require("../services/leavePolicyService");

const router = express.Router();

// Submit leave request (Employee only)
router.post("/", authenticateToken, async (req, res) => {
  try {
    const { leaveType, startDate, endDate, reason } = req.body;

    // Validate dates
    const start = new Date(startDate);
    const end = new Date(endDate);
    if (
      Number.isNaN(start.getTime()) ||
      Number.isNaN(end.getTime()) ||
      (end - start) / 86400000 > 366
    ) {
      return res.status(400).json({ message: "Leave dates must be valid and span at most one year" });
    }
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    if (start < today) {
      return res
        .status(400)
        .json({ message: "Start date cannot be in the past" });
    }

    if (end < start) {
      return res
        .status(400)
        .json({ message: "End date must be after start date" });
    }

    const notice = validateStartDate(leaveType, startDate);
    if (!notice.ok) {
      return res.status(400).json({ message: notice.message });
    }

    // Check for overlapping leaves for the same employee
    const overlappingLeave = await Leave.findOne({
      employee: req.user._id,
      status: { $in: ["pending", "approved"] },
      $or: [
        {
          startDate: { $lte: end },
          endDate: { $gte: start },
        },
      ],
    });

    if (overlappingLeave) {
      return res.status(400).json({
        message: "You have overlapping leave requests for these dates",
      });
    }

    // Get company leave policy to check for company-wide overlap restrictions
    const User = require("../models/User");
    const Company = require("../models/Company");
    const company = await Company.findById(req.user.company._id);

    if (!company) {
      return res.status(400).json({ message: "Company not found" });
    }

    // Check for company-wide overlapping leaves if policy requires it
    if (company.leavePolicy?.preventOverlappingLeaves) {
      const companyOverlappingLeaves = await Leave.find({
        company: req.user.company._id,
        employee: { $ne: req.user._id }, // Exclude current user
        status: { $in: ["pending", "approved"] },
        $or: [
          {
            startDate: { $lte: end },
            endDate: { $gte: start },
          },
        ],
      }).populate("employee", "name employeeId profilePicture");

      if (companyOverlappingLeaves.length > 0) {
        const conflictingEmployees = companyOverlappingLeaves
          .map(
            (leave) => `${leave.employee.name} (${leave.employee.employeeId})`
          )
          .join(", ");

        return res.status(400).json({
          message: `Cannot approve leave request. The following employees already have leave during these dates: ${conflictingEmployees}. Company policy prevents overlapping leaves.`,
        });
      }
    }

    // Check for maximum concurrent leaves limit
    if (
      company.leavePolicy?.maxConcurrentLeaves &&
      company.leavePolicy.maxConcurrentLeaves > 0
    ) {
      const concurrentLeaves = await Leave.countDocuments({
        company: req.user.company._id,
        employee: { $ne: req.user._id },
        status: { $in: ["pending", "approved"] },
        $or: [
          {
            startDate: { $lte: end },
            endDate: { $gte: start },
          },
        ],
      });

      if (concurrentLeaves >= company.leavePolicy.maxConcurrentLeaves) {
        return res.status(400).json({
          message: `Cannot submit leave request. Maximum ${company.leavePolicy.maxConcurrentLeaves} employees can be on leave simultaneously during these dates. Currently ${concurrentLeaves} employees have leave approved/pending.`,
        });
      }
    }

    // Calculate requested days
    const timeDiff = end.getTime() - start.getTime();
    const requestedDays = Math.ceil(timeDiff / (1000 * 3600 * 24)) + 1;

    // Check leave balance/quota
    const user = await User.findById(req.user._id);
    const leaveBalance = await user.getLeaveBalance(leaveType);

    if (leaveType !== "unpaid" && requestedDays > leaveBalance.remaining) {
      return res.status(400).json({
        message: `Insufficient leave balance. You have ${leaveBalance.remaining} ${leaveType} days remaining, but requested ${requestedDays} days.`,
      });
    }

    // Create leave request
    const leave = new Leave({
      employee: req.user._id,
      company: req.user.company._id,
      leaveType,
      startDate: start,
      endDate: end,
      reason,
    });

    await leave.save();
    await leave.populate(
      "employee",
      "name employeeId department profilePicture"
    );

    // Real-time: notify all admins so their dashboard pending-count, sidebar
    // badge and leave list update instantly (in addition to the per-admin
    // notification pushed by notifyLeaveRequest below).
    SocketService.toCompanyAdmins(leave.company, SocketService.events.LEAVE_NEW, {
      _id: leave._id,
      employeeName: leave.employee && leave.employee.name,
      leaveType: leave.leaveType,
      totalDays: leave.totalDays,
      startDate: leave.startDate,
      endDate: leave.endDate,
      status: leave.status,
    });
    SocketService.statsUpdate(leave.company, "dashboard");

    // Send notifications to admins (non-blocking - don't fail request if email fails)
    const admins = await User.find({
      company: req.user.company._id,
      role: "admin",
      status: "active",
    }).populate("company");

    // Return success response immediately to prevent frontend timeout
    res.status(201).json({
      message: "Leave request submitted successfully",
      leave,
      success: true,
    });

    // Send notifications to admins asynchronously (non-blocking)
    // This happens after the response is sent to prevent timeout
    setImmediate(async () => {
      try {
        console.log(
          `Sending notifications to ${admins.length} admin(s) asynchronously`
        );

        // Process notifications in background
        const notificationPromises = admins.map(async (admin) => {
          try {
            // Send email notification with timeout
            const emailPromise = Promise.race([
              sendLeaveRequestNotification(admin, user, leave),
              new Promise((_, reject) =>
                setTimeout(
                  () => reject(new Error("Email timeout after 8s")),
                  8000
                )
              ),
            ]);

            await emailPromise;
          } catch (emailError) {
            console.error(
              `Failed to send email to admin ${admin.email}:`,
              emailError.message
            );
          }

          try {
            // Send in-app notification
            await notifyLeaveRequest(leave, admin);
            console.log(`In-app notification sent to admin: ${admin.name}`);
          } catch (notificationError) {
            console.error(
              `Failed to send in-app notification to admin ${admin.name}:`,
              notificationError.message
            );
          }
        });

        // Wait for all notifications to complete (or timeout)
        await Promise.allSettled(notificationPromises);
        console.log(
          `Background notification processing completed for leave request ${leave._id}`
        );
      } catch (error) {
        console.error(
          `Background notification processing failed:`,
          error.message
        );
      }
    });
  } catch (error) {
    console.error("Leave submission error:", error);
    res.status(500).json({
      message: "Failed to submit leave request",
      error: error.message,
    });
  }
});

// Get leave requests
router.get("/", authenticateToken, async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));
    const skip = (page - 1) * limit;
    const status = req.query.status;
    const employeeId = req.query.employeeId;

    let query = { company: req.user.company._id };

    // If employee, only show their own leaves
    if (req.user.role === "employee") {
      query.employee = req.user._id;
    } else if (employeeId) {
      // Admin can filter by specific employee
      query.employee = employeeId;
    }

    // Filter by status if provided
    if (status && ["pending", "approved", "rejected"].includes(status)) {
      query.status = status;
    }

    const leaves = await Leave.find(query)
      .populate(
        "employee",
        "name employeeId department position profilePicture"
      )
      .populate("reviewedBy", "name")
      .skip(skip)
      .limit(limit)
      .sort({ appliedDate: -1 });

    const total = await Leave.countDocuments(query);

    res.status(200).json({
      leaves,
      pagination: {
        current: page,
        pages: Math.ceil(total / limit),
        total,
      },
    });
  } catch (error) {
    res.status(500).json({
      message: "Failed to get leave requests",
      error: error.message,
    });
  }
});

// GET /:id lives at the BOTTOM of this file, not here. Express matches in
// declaration order, so a "/:id" declared above "/balance", "/policy" and
// "/my-leaves" swallows all three - Leave.findOne({ _id: "balance" }) throws a
// CastError and the caller gets a 500 instead of their data.

// Approve/Reject leave request (Admin only)
router.put(
  "/:id/review",
  authenticateToken,
  authorizeRoles("admin"),
  async (req, res) => {
    try {
      const { status, reviewComments } = req.body;

      if (!["approved", "rejected"].includes(status)) {
        return res
          .status(400)
          .json({ message: "Status must be approved or rejected" });
      }


      // Nobody approves their own request while another admin could.
      const ownRequest = await Leave.exists({
        _id: req.params.id,
        company: req.user.company._id,
        employee: req.user._id,
      });
      if (ownRequest) {
        const otherAdmins = await User.countDocuments({
          company: req.user.company._id,
          role: "admin",
          status: "active",
          isActive: true,
          _id: { $ne: req.user._id },
        });
        if (otherAdmins > 0) {
          return res.status(403).json({ message: "Your own request must be reviewed by another admin" });
        }
      }

      const leave = await Leave.findOneAndUpdate(
        {
          _id: req.params.id,
          company: req.user.company._id,
          status: "pending", // Only pending leaves can be reviewed
        },
        {
          status,
          reviewedBy: req.user._id,
          reviewedDate: new Date(),
          reviewComments,
        },
        { new: true }
      )
        .populate("employee", "name employeeId department email profilePicture")
        .populate("reviewedBy", "name")
        .populate("company", "name");

      if (!leave) {
        return res.status(404).json({
          message: "Leave request not found or already reviewed",
        });
      }

      // The decision is already saved, so the email goes out in the background.
      // Awaiting it held the reviewer on "Approving..." through the email
      // service's retries and back-off (6s and more when delivery is failing).
      // A failed send is logged; the in-app notification below still reaches
      // the employee.
      let inAppNotificationFailed = false;

      Promise.resolve()
        .then(() => sendLeaveStatusNotification(leave.employee, leave, req.user))
        .catch((emailError) => {
          console.error(
            `Failed to send email notification to employee ${leave.employee.email}:`,
            emailError.message
          );
        });

      // Real-time: the employee's own dashboard/leave list + the admin dashboard
      // both react instantly to the decision. Admins get it too, so a second
      // reviewer's list and chip counts do not sit on a decision already made.
      const reviewPayload = {
        _id: leave._id,
        status,
        leaveType: leave.leaveType,
        totalDays: leave.totalDays,
      };
      SocketService.toUser(
        leave.employee._id || leave.employee,
        SocketService.events.LEAVE_REVIEWED,
        reviewPayload
      );
      SocketService.toCompanyAdmins(
        leave.company,
        SocketService.events.LEAVE_REVIEWED,
        reviewPayload
      );
      SocketService.statsUpdate(leave.company, "dashboard");

      try {
        // Try to send in-app notification
        if (status === "approved") {
          await notifyLeaveApproval(leave, leave.employee);
        } else if (status === "rejected") {
          await notifyLeaveRejection(leave, leave.employee, reviewComments);
        }
      } catch (notificationError) {
        console.error(
          `Failed to send in-app notification to employee ${leave.employee.name}:`,
          notificationError.message
        );
        inAppNotificationFailed = true;
      }

      // Prepare response message
      let message = `Leave request ${status} successfully`;
      let warnings = [];

      if (inAppNotificationFailed) {
        warnings.push("In-app notification may have failed");
      }

      if (warnings.length > 0) {
        message +=
          ". " + warnings.join(", ") + ", but the status has been updated.";
      }

      res.status(200).json({
        message,
        leave,
        warnings: warnings.length > 0 ? warnings : undefined,
      });
    } catch (error) {
      res.status(500).json({
        message: "Failed to review leave request",
        error: error.message,
      });
    }
  }
);

const EXPLANATION_OUTCOMES = {
  sick: "Sick leave",
  casual: "Casual leave",
  emergency: "Emergency leave",
  worked: "Worked, the punch was missed",
};

const shortDate = (d) =>
  new Date(d).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });

// Explain an automatically recorded leave day (the employee it charged).
router.post("/:id/explanation", authenticateToken, async (req, res) => {
  try {
    const { outcome, note } = req.body || {};
    if (!EXPLANATION_OUTCOMES[outcome]) {
      return res.status(400).json({
        message: "Choose what happened: sick, casual, emergency or worked",
      });
    }
    const text = String(note || "").trim();
    if (text.length < 3) {
      return res.status(400).json({ message: "Write the reason for the day" });
    }
    if (text.length > 500) {
      return res.status(400).json({ message: "Keep the reason under 500 characters" });
    }

    const leave = await Leave.findOne({
      _id: req.params.id,
      employee: req.user._id,
      company: req.user.company._id,
    });
    if (!leave) {
      return res.status(404).json({ message: "Leave not found" });
    }
    if (!leave.isAutoMarked) {
      return res.status(400).json({
        message: "Only a day recorded automatically can be explained",
      });
    }
    const current = leave.explanation?.status;
    if (current === "pending") {
      return res.status(400).json({ message: "Your new reason is already waiting for review" });
    }
    if (current === "approved") {
      return res.status(400).json({ message: "This day has already been settled" });
    }

    leave.explanation = {
      outcome,
      note: text,
      status: "pending",
      submittedAt: new Date(),
    };
    await leave.save();
    await leave.populate("employee", "name employeeId department profilePicture");

    const payload = {
      _id: leave._id,
      status: leave.status,
      leaveType: leave.leaveType,
      explanation: "pending",
    };
    SocketService.toCompanyAdmins(leave.company, SocketService.events.LEAVE_REVIEWED, payload);
    SocketService.statsUpdate(leave.company, "dashboard");

    res.status(200).json({ message: "New reason sent to your admin", leave });

    setImmediate(async () => {
      try {
        const admins = await User.find({
          company: leave.company,
          role: "admin",
          status: "active",
        }).select("_id");
        await Promise.all(
          admins.map((admin) =>
            createNotification({
              recipient: admin._id,
              sender: req.user._id,
              company: leave.company,
              type: "leave_request",
              title: "Leave reason to approve",
              message: `${leave.employee.name} rewrote the reason for the automatic leave on ${shortDate(
                leave.startDate
              )} (${EXPLANATION_OUTCOMES[outcome]}): "${text}"`,
              leaveId: leave._id,
            }).catch((error) =>
              console.error("Explanation notification failed:", error.message)
            )
          )
        );
      } catch (error) {
        console.error("Explanation notification failed:", error.message);
      }
    });
  } catch (error) {
    res.status(500).json({ message: "Failed to send the explanation", error: error.message });
  }
});

// Approve or decline an employee's explanation of an automatic leave day.
router.put(
  "/:id/explanation/review",
  authenticateToken,
  authorizeRoles("admin"),
  async (req, res) => {
    try {
      const { decision, comment } = req.body || {};
      if (!["approved", "rejected"].includes(decision)) {
        return res.status(400).json({ message: "Decision must be approved or rejected" });
      }
      const reviewComment = String(comment || "").trim().slice(0, 500);

      const leave = await Leave.findOne({
        _id: req.params.id,
        company: req.user.company._id,
        isAutoMarked: true,
        "explanation.status": "pending",
      }).populate("employee", "name employeeId department email profilePicture");
      if (!leave) {
        return res.status(404).json({ message: "No explanation waiting for review on this leave" });
      }
      if (String(leave.employee._id) === String(req.user._id)) {
        return res.status(403).json({ message: "Your own explanation must be reviewed by another admin" });
      }

      const employeeId = leave.employee._id;
      const outcome = leave.explanation.outcome;
      const day = shortDate(leave.startDate);
      let message;
      let removed = false;

      if (decision === "rejected") {
        leave.explanation.status = "rejected";
        leave.explanation.reviewedBy = req.user._id;
        leave.explanation.reviewedAt = new Date();
        leave.explanation.reviewComment = reviewComment;
        await leave.save();
        message = `Your new reason for ${day} was declined. The day stays as ${leave.leaveType} leave with its recorded reason.${
          reviewComment ? ` Note: ${reviewComment}` : ""
        }`;
      } else if (outcome === "worked") {
        // They were at work: the day was never leave. Removing the record is
        // what returns it, as when punches that prove the day arrive late.
        await Leave.deleteOne({ _id: leave._id });
        removed = true;
        message = `Your reason for ${day} was approved. The automatic leave was removed and the day is back in your balance.`;
      } else {
        // Emergency leave sits outside the yearly allowance; sick and casual
        // must have a day left to take this one.
        if (leave.leaveType !== outcome && ["sick", "casual"].includes(outcome)) {
          const owner = await User.findById(employeeId);
          const balance = await owner.getLeaveBalance(outcome);
          if ((balance?.remaining ?? 0) < (leave.totalDays || 1)) {
            return res.status(400).json({
              message: `${leave.employee.name} has no ${outcome} leave left, so the day cannot be moved to it. Decline the explanation or ask them to choose another reason.`,
            });
          }
        }
        const from = leave.leaveType;
        leave.leaveType = outcome;
        // The employee's own words replace the rule's "No attendance..." text.
        leave.reason = leave.explanation.note;
        leave.explanation.status = "approved";
        leave.explanation.reviewedBy = req.user._id;
        leave.explanation.reviewedAt = new Date();
        leave.explanation.reviewComment = reviewComment;
        leave.reviewComments =
          from === outcome
            ? "Reason updated by the employee and approved"
            : `Reason approved: recorded as ${outcome} leave instead of ${from} leave`;
        leave.reviewedBy = req.user._id;
        leave.reviewedDate = new Date();
        await leave.save();
        message = `Your reason for ${day} was approved and is now on the leave, recorded as ${outcome} leave.`;
      }

      const payload = { _id: leave._id, status: leave.status, removed, explanation: decision };
      SocketService.toUser(employeeId, SocketService.events.LEAVE_REVIEWED, payload);
      SocketService.toCompanyAdmins(leave.company, SocketService.events.LEAVE_REVIEWED, payload);
      SocketService.statsUpdate(leave.company, "dashboard");

      createNotification({
        recipient: employeeId,
        sender: req.user._id,
        company: leave.company,
        type: decision === "approved" ? "leave_approved" : "leave_rejected",
        title: decision === "approved" ? "Explanation approved" : "Explanation declined",
        message,
        leaveId: removed ? null : leave._id,
      }).catch((error) =>
        console.error("Explanation decision notification failed:", error.message)
      );

      res.status(200).json({
        message: decision === "approved" ? "Explanation approved" : "Explanation declined",
        removed,
        leave: removed ? null : leave,
      });
    } catch (error) {
      res.status(500).json({ message: "Failed to review the explanation", error: error.message });
    }
  }
);

// Delete leave request (Admin only - for emergencies)
router.delete(
  "/:id",
  authenticateToken,
  authorizeRoles("admin"),
  async (req, res) => {
    try {
      const leave = await Leave.findOneAndDelete({
        _id: req.params.id,
        company: req.user.company._id,
      }).populate("employee", "name email profilePicture");

      if (!leave) {
        return res.status(404).json({ message: "Leave request not found" });
      }

      res.status(200).json({
        message: "Leave request deleted successfully",
      });
    } catch (error) {
      res.status(500).json({
        message: "Failed to delete leave request",
        error: error.message,
      });
    }
  }
);

// Get leave balance for current user
router.get("/balance", authenticateToken, async (req, res) => {
  try {
    const user = await User.findById(req.user._id);
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    const currentYear = new Date().getFullYear();

    // Calculate leave balances manually to avoid circular dependency
    const leaveTypes = ["annual", "sick", "casual"];
    const balances = {};

    for (const type of leaveTypes) {
      // Get used leaves for this type in current year
      const usedLeaves = await Leave.aggregate([
        {
          $match: {
            employee: user._id,
            leaveType: type,
            status: "approved",
            startDate: {
              $gte: new Date(currentYear, 0, 1),
              $lt: new Date(currentYear + 1, 0, 1),
            },
          },
        },
        {
          $group: {
            _id: null,
            totalDays: { $sum: "$totalDays" },
          },
        },
      ]);

      const usedDays = usedLeaves.length > 0 ? usedLeaves[0].totalDays : 0;
      const quota = user.leaveQuota[type] || 0;

      balances[type] = {
        total: quota,
        used: usedDays,
        remaining: Math.max(0, quota - usedDays),
      };
    }

    const response = {
      employee: {
        id: user._id,
        name: user.name,
        employeeId: user.employeeId,
      },
      year: currentYear,
      balance: balances,
    };

    res.status(200).json(response);
  } catch (error) {
    console.error("=== BALANCE ERROR ===");
    console.error("Leave balance error for user:", req.user?._id);
    console.error("Error message:", error.message);
    console.error("Error stack:", error.stack);
    console.error("=== BALANCE ERROR END ===");
    res.status(500).json({
      message: "Failed to get leave balance",
      error: error.message,
    });
  }
});

// Get leave balance for employee
router.get("/balance/:employeeId", authenticateToken, async (req, res) => {
  try {
    let employeeId = req.params.employeeId;

    // If employee, they can only see their own balance
    if (req.user.role === "employee") {
      employeeId = req.user._id;
    } else if (!employeeId) {
      return res.status(400).json({ message: "Employee ID required" });
    }

    // Verify employee belongs to the same company
    const employee = await User.findOne({
      _id: employeeId,
      company: req.user.company._id,
    }).populate("company");

    if (!employee) {
      return res.status(404).json({ message: "Employee not found" });
    }

    // Calculate current year leaves
    const currentYear = new Date().getFullYear();
    const yearStart = new Date(currentYear, 0, 1);
    const yearEnd = new Date(currentYear, 11, 31);

    const leaves = await Leave.find({
      employee: employeeId,
      status: "approved",
      startDate: { $gte: yearStart, $lte: yearEnd },
    });

    // Calculate used leaves by type
    const usedLeaves = {
      annual: 0,
      sick: 0,
      casual: 0,
      maternity: 0,
      paternity: 0,
      emergency: 0,
      unpaid: 0,
    };

    leaves.forEach((leave) => {
      usedLeaves[leave.leaveType] += leave.totalDays;
    });

    // Company leave policy. Defaults follow the current allocation:
    // Annual 10, Casual 10, Sick 8 (Total 28).
    const policy = employee.company.leavePolicy || {};
    const correctedPolicy = {
      annualLeave: policy.annualLeave || 10,
      sickLeave: policy.sickLeave || 8,
      casualLeave: policy.casualLeave || 10,
      maternityLeave: policy.maternityLeave || 90,
      paternityLeave: policy.paternityLeave || 15,
    };

    const balance = {
      annual: {
        total: correctedPolicy.annualLeave,
        used: usedLeaves.annual,
        remaining: correctedPolicy.annualLeave - usedLeaves.annual,
      },
      sick: {
        total: correctedPolicy.sickLeave,
        used: usedLeaves.sick,
        remaining: correctedPolicy.sickLeave - usedLeaves.sick,
      },
      casual: {
        total: correctedPolicy.casualLeave,
        used: usedLeaves.casual,
        remaining: correctedPolicy.casualLeave - usedLeaves.casual,
      },
      maternity: {
        total: correctedPolicy.maternityLeave,
        used: usedLeaves.maternity,
        remaining: correctedPolicy.maternityLeave - usedLeaves.maternity,
      },
      paternity: {
        total: correctedPolicy.paternityLeave,
        used: usedLeaves.paternity,
        remaining: correctedPolicy.paternityLeave - usedLeaves.paternity,
      },
    };

    res.status(200).json({
      employee: {
        id: employee._id,
        name: employee.name,
        employeeId: employee.employeeId,
      },
      year: currentYear,
      balance,
    });
  } catch (error) {
    res.status(500).json({
      message: "Failed to get leave balance",
      error: error.message,
    });
  }
});

// Get leave statistics (Admin only)
router.get(
  "/stats/dashboard",
  authenticateToken,
  authorizeRoles("admin"),
  async (req, res) => {
    try {

      if (!req.user) {
        return res
          .status(401)
          .json({ message: "Authentication failed - user not found" });
      }

      const currentMonth = new Date();
      const startOfMonth = new Date(
        currentMonth.getFullYear(),
        currentMonth.getMonth(),
        1
      );
      const endOfMonth = new Date(
        currentMonth.getFullYear(),
        currentMonth.getMonth() + 1,
        0
      );
      const companyId = req.user.company._id || req.user.company;
      console.log("Using company ID for queries:", companyId);
      // Total leaves this month
      const thisMonthLeaves = await Leave.countDocuments({
        company: req.user.company._id,
        appliedDate: { $gte: startOfMonth, $lte: endOfMonth },
      });

      // Pending leaves
      const pendingLeaves = await Leave.countDocuments({
        company: req.user.company._id,
        status: "pending",
      });

      // Total employees
      const totalEmployees = await User.countDocuments({
        company: req.user.company._id,
        role: "employee",
        isActive: true,
      });

      // Leave by type this month
      const leavesByType = await Leave.aggregate([
        {
          $match: {
            company: req.user.company._id,
            appliedDate: { $gte: startOfMonth, $lte: endOfMonth },
          },
        },
        {
          $group: {
            _id: "$leaveType",
            count: { $sum: 1 },
          },
        },
      ]);

      // Leave by status
      const leavesByStatus = await Leave.aggregate([
        {
          $match: {
            company: req.user.company._id,
          },
        },
        {
          $group: {
            _id: "$status",
            count: { $sum: 1 },
          },
        },
      ]);

      res.status(200).json({
        thisMonthLeaves,
        pendingLeaves,
        totalEmployees,
        leavesByType,
        leavesByStatus,
      });
    } catch (error) {
      console.error("Dashboard stats error:", error);
      res.status(500).json({
        message: "Failed to get leave statistics",
        error: error.message,
      });
    }
  }
);

// Get leave policy (Admin only)
router.get(
  "/policy",
  authenticateToken,
  authorizeRoles("admin"),
  async (req, res) => {
    try {
      const user = await User.findById(req.user._id).populate("company");
      if (!user || !user.company) {
        return res.status(404).json({ message: "Company not found" });
      }

      const policy = user.company.leavePolicy || {};

      // Company-wide leave policy. Defaults follow the current allocation:
      // Annual 10, Casual 10, Sick 8 (Total 28). Maternity/Paternity are
      // separate statutory leaves, not part of the 28-day allocation.
      const resolvedPolicy = {
        annual: policy.annualLeave || 10,
        sick: policy.sickLeave || 8,
        casual: policy.casualLeave || 10,
        maternityLeave: policy.maternityLeave || 90,
        paternityLeave: policy.paternityLeave || 15,
      };

      res.status(200).json({
        policy: resolvedPolicy,
      });
    } catch (error) {
      console.error("Leave policy error:", error);
      res.status(500).json({
        message: "Failed to get leave policy",
        error: error.message,
      });
    }
  }
);

// Update leave policy (Admin only)
router.put(
  "/policy",
  authenticateToken,
  authorizeRoles("admin"),
  async (req, res) => {
    try {
      const { policy } = req.body;

      if (!policy || typeof policy !== "object") {
        return res.status(400).json({ message: "Policy payload is required" });
      }

      const Company = require("../models/Company");
      const user = await User.findById(req.user._id);

      // Validate policy settings
      if (
        policy.maxConcurrentLeaves !== null &&
        policy.maxConcurrentLeaves !== undefined
      ) {
        if (policy.maxConcurrentLeaves < 0) {
          return res.status(400).json({
            message: "Maximum concurrent leaves cannot be negative",
          });
        }
      }

      // Merge into the existing policy so flags (preventOverlappingLeaves,
      // maxConcurrentLeaves) are preserved. Accept both the short frontend keys
      // (annual/sick/casual) and the schema keys (annualLeave/...).
      const company = await Company.findById(user.company._id);
      if (!company) {
        return res.status(404).json({ message: "Company not found" });
      }
      const existing = company.leavePolicy?.toObject
        ? company.leavePolicy.toObject()
        : company.leavePolicy || {};

      const num = (...vals) =>
        vals.find((v) => v !== undefined && v !== null && v !== "");

      company.leavePolicy = {
        ...existing,
        annualLeave: num(policy.annual, policy.annualLeave, existing.annualLeave, 10),
        sickLeave: num(policy.sick, policy.sickLeave, existing.sickLeave, 8),
        casualLeave: num(policy.casual, policy.casualLeave, existing.casualLeave, 10),
        maternityLeave: num(policy.maternity, policy.maternityLeave, existing.maternityLeave, 90),
        paternityLeave: num(policy.paternity, policy.paternityLeave, existing.paternityLeave, 15),
        preventOverlappingLeaves:
          policy.preventOverlappingLeaves ?? existing.preventOverlappingLeaves ?? false,
        maxConcurrentLeaves:
          policy.maxConcurrentLeaves ?? existing.maxConcurrentLeaves ?? null,
      };
      await company.save();

      res.status(200).json({
        message: "Leave policy updated successfully",
        policy: company.leavePolicy,
      });
    } catch (error) {
      console.error("Update leave policy error:", error);
      res.status(500).json({
        message: "Failed to update leave policy",
        error: error.message,
      });
    }
  }
);

// Update employee leave allocation (Admin only)
router.put(
  "/allocation/:employeeId",
  authenticateToken,
  authorizeRoles("admin"),
  async (req, res) => {
    try {
      const { employeeId } = req.params;
      const { allocations } = req.body;

      // Find the employee and verify they belong to the same company
      const employee = await User.findOne({
        _id: employeeId,
        company: req.user.company._id,
        role: "employee",
      });

      if (!employee) {
        return res.status(404).json({ message: "Employee not found" });
      }

      // Update the employee's leave quota (the correct field name in the User model)
      const updatedEmployee = await User.findByIdAndUpdate(
        employeeId,
        {
          $set: {
            "leaveQuota.annual": allocations.annual || 0,
            "leaveQuota.sick": allocations.sick || 0,
            "leaveQuota.casual": allocations.casual || 0,
            "leaveQuota.maternity": allocations.maternity || 0,
            "leaveQuota.paternity": allocations.paternity || 0,
            "leaveQuota.emergency": allocations.emergency || 0,
          },
        },
        { new: true, runValidators: true }
      ).populate("company");

      res.status(200).json({
        message: "Leave allocation updated successfully",
        employee: updatedEmployee,
      });
    } catch (error) {
      console.error("Leave allocation update error:", error);
      res.status(500).json({
        message: "Failed to update leave allocation",
        error: error.message,
      });
    }
  }
);

// Quick setup endpoint to enable overlap prevention (Admin only)
router.post(
  "/policy/prevent-overlaps",
  authenticateToken,
  authorizeRoles("admin"),
  async (req, res) => {
    try {
      const Company = require("../models/Company");

      const company = await Company.findByIdAndUpdate(
        req.user.company._id,
        {
          "leavePolicy.preventOverlappingLeaves": true,
        },
        { new: true, runValidators: true }
      );

      res.status(200).json({
        message: "Overlapping leave prevention enabled successfully",
        policy: company.leavePolicy,
      });
    } catch (error) {
      console.error("Enable overlap prevention error:", error);
      res.status(500).json({
        message: "Failed to enable overlap prevention",
        error: error.message,
      });
    }
  }
);

// Quick setup endpoint to set maximum concurrent leaves (Admin only)
router.post(
  "/policy/max-concurrent/:maxCount",
  authenticateToken,
  authorizeRoles("admin"),
  async (req, res) => {
    try {
      const maxCount = parseInt(req.params.maxCount);

      if (maxCount < 0) {
        return res.status(400).json({
          message: "Maximum concurrent leaves cannot be negative",
        });
      }

      const Company = require("../models/Company");

      const company = await Company.findByIdAndUpdate(
        req.user.company._id,
        {
          "leavePolicy.maxConcurrentLeaves": maxCount,
        },
        { new: true, runValidators: true }
      );

      res.status(200).json({
        message: `Maximum concurrent leaves set to ${maxCount}`,
        policy: company.leavePolicy,
      });
    } catch (error) {
      console.error("Set max concurrent leaves error:", error);
      res.status(500).json({
        message: "Failed to set maximum concurrent leaves",
        error: error.message,
      });
    }
  }
);

// ADD THIS ROUTE - Place it BEFORE any routes with /:id parameter
router.get("/my-leaves", authenticateToken, async (req, res) => {
  try {

    const leaves = await Leave.find({
      employee: req.user._id,
    })
      .populate("employee", "name email employeeId")
      .sort({ createdAt: -1 })
      .lean();

    console.log("Found leaves for employee:", leaves.length);

    res.status(200).json({
      success: true,
      count: leaves.length,
      data: {
        leaves: leaves,
      },
    });
  } catch (error) {
    console.error("Error fetching employee leaves:", error);
    res.status(500).json({
      success: false,
      message: "Failed to fetch leaves",
      error: error.message,
    });
  }
});

// Make sure this route is AFTER the my-leaves route above
router.get("/:id", authenticateToken, async (req, res) => {
  try {
    let query = { _id: req.params.id, company: req.user.company._id };

    // If employee, only show their own leave
    if (req.user.role === "employee") {
      query.employee = req.user._id;
    }

    const leave = await Leave.findOne(query)
      .populate(
        "employee",
        "name employeeId department position profilePicture"
      )
      .populate("reviewedBy", "name");

    if (!leave) {
      return res.status(404).json({ message: "Leave request not found" });
    }

    res.status(200).json({ leave });
  } catch (error) {
    res.status(500).json({
      message: "Failed to get leave request",
      error: error.message,
    });
  }
});

module.exports = router;
