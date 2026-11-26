
import { Op } from "sequelize";

import { User, AuthSession } from "../../models/index.js";
import { authenticate } from "../../middleware/authenticate.js";
import {
  hashPassword,
} from "../../services/auth/passwordService.js";

const ALLOWED_ROLES = ["admin", "staff"];

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function publicUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    phone: user.phone,
    role: user.role,
    isActive: user.isActive,
    lastLoginAt: user.lastLoginAt,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

async function requireAdmin(request, reply) {
  if (request.authUser?.role !== "admin") {
    return reply.code(403).send({
      success: false,
      message: "Administrator access is required.",
    });
  }
}

async function revokeUserSessions(userId) {
  await AuthSession.update(
    { revokedAt: new Date() },
    {
      where: {
        userId,
        revokedAt: null,
      },
    }
  );
}

function isDuplicateError(error) {
  return error.name === "SequelizeUniqueConstraintError";
}

export default async function adminUserRoutes(fastify) {
  fastify.addHook("preHandler", authenticate);
  fastify.addHook("preHandler", requireAdmin);

  // GET /api/admin/users
  // List users with search, role and status filters.
  fastify.get("/", async (request, reply) => {
    try {
      const {
        search = "",
        role,
        status,
      } = request.query;

      const page = Number(request.query.page || 1);
      const limit = Number(request.query.limit || 20);

      if (
        !Number.isInteger(page) ||
        page < 1 ||
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > 100
      ) {
        return reply.code(400).send({
          success: false,
          message: "Invalid pagination parameters.",
        });
      }

      if (role && !ALLOWED_ROLES.includes(role)) {
        return reply.code(400).send({
          success: false,
          message: "Invalid user role filter.",
        });
      }

      if (
        status !== undefined &&
        status !== "" &&
        !["active", "inactive"].includes(status)
      ) {
        return reply.code(400).send({
          success: false,
          message: "Status must be active or inactive.",
        });
      }

      const where = {
        role: {
          [Op.in]: ALLOWED_ROLES,
        },
      };

      if (search.trim()) {
        where[Op.or] = [
          {
            name: {
              [Op.iLike]: `%${search.trim()}%`,
            },
          },
          {
            email: {
              [Op.iLike]: `%${search.trim()}%`,
            },
          },
          {
            phone: {
              [Op.iLike]: `%${search.trim()}%`,
            },
          },
        ];
      }

      if (role) {
        where.role = role;
      }

      if (status) {
        where.isActive = status === "active";
      }

      const offset = (page - 1) * limit;

      const { count, rows } = await User.findAndCountAll({
        where,
        attributes: [
          "id",
          "name",
          "email",
          "phone",
          "role",
          "isActive",
          "lastLoginAt",
          "createdAt",
          "updatedAt",
        ],
        order: [["createdAt", "DESC"]],
        limit,
        offset,
      });

      return reply.send({
        success: true,
        pagination: {
          total: count,
          page,
          limit,
          totalPages: Math.ceil(count / limit),
        },
        users: rows.map(publicUser),
      });
    } catch (error) {
      fastify.log.error(error, "Failed to retrieve users");

      return reply.code(500).send({
        success: false,
        message: "Failed to retrieve users.",
      });
    }
  });

  // GET /api/admin/users/:id
  // Retrieve one user.
  fastify.get("/:id", async (request, reply) => {
    try {
      const user = await User.findOne({
        where: {
          id: request.params.id,
          role: {
            [Op.in]: ALLOWED_ROLES,
          },
        },
        attributes: [
          "id",
          "name",
          "email",
          "phone",
          "role",
          "isActive",
          "lastLoginAt",
          "createdAt",
          "updatedAt",
        ],
      });

      if (!user) {
        return reply.code(404).send({
          success: false,
          message: "User not found.",
        });
      }

      return reply.send({
        success: true,
        user: publicUser(user),
      });
    } catch (error) {
      fastify.log.error(error, "Failed to retrieve user");

      return reply.code(500).send({
        success: false,
        message: "Failed to retrieve user.",
      });
    }
  });

  // POST /api/admin/users
  // Create an administrator or staff account.
  fastify.post("/", async (request, reply) => {
    try {
      const {
        name,
        email,
        phone = null,
        password,
        role,
      } = request.body || {};

      if (
        typeof name !== "string" ||
        !name.trim() ||
        typeof email !== "string" ||
        !isValidEmail(email.trim()) ||
        typeof password !== "string" ||
        password.length < 12 ||
        !ALLOWED_ROLES.includes(role)
      ) {
        return reply.code(400).send({
          success: false,
          message:
            "Name, valid email, password of at least 12 characters, and a valid role are required.",
        });
      }

      if (
        phone !== null &&
        phone !== "" &&
        typeof phone !== "string"
      ) {
        return reply.code(400).send({
          success: false,
          message: "Invalid phone number.",
        });
      }

      const normalizedEmail = email.trim().toLowerCase();
      const normalizedPhone = phone?.trim() || null;

      const existingUser = await User.findOne({
        where: {
          [Op.or]: [
            { email: normalizedEmail },
            ...(normalizedPhone ? [{ phone: normalizedPhone }] : []),
          ],
        },
      });

      if (existingUser) {
        return reply.code(409).send({
          success: false,
          message: "An account with this email or phone number already exists.",
        });
      }

      const passwordHash = await hashPassword(password);

      const user = await User.create({
        name: name.trim(),
        email: normalizedEmail,
        phone: normalizedPhone,
        passwordHash,
        role,
        isActive: true,
      });

      return reply.code(201).send({
        success: true,
        message: "User created successfully.",
        user: publicUser(user),
      });
    } catch (error) {
      fastify.log.error(error, "Failed to create user");

      if (isDuplicateError(error)) {
        return reply.code(409).send({
          success: false,
          message: "An account with this email or phone number already exists.",
        });
      }

      return reply.code(500).send({
        success: false,
        message: "Failed to create user.",
      });
    }
  });

  // PATCH /api/admin/users/:id
  // Update name, email, phone and role.
  fastify.patch("/:id", async (request, reply) => {
    try {
      const user = await User.findOne({
        where: {
          id: request.params.id,
          role: {
            [Op.in]: ALLOWED_ROLES,
          },
        },
      });

      if (!user) {
        return reply.code(404).send({
          success: false,
          message: "User not found.",
        });
      }

      const { name, email, phone, role } = request.body || {};
      const updates = {};

      if (name !== undefined) {
        if (typeof name !== "string" || !name.trim()) {
          return reply.code(400).send({
            success: false,
            message: "A valid name is required.",
          });
        }
        updates.name = name.trim();
      }

      if (email !== undefined) {
        if (
          typeof email !== "string" ||
          !isValidEmail(email.trim())
        ) {
          return reply.code(400).send({
            success: false,
            message: "A valid email address is required.",
          });
        }
        updates.email = email.trim().toLowerCase();
      }

      if (phone !== undefined) {
        if (
          phone !== null &&
          phone !== "" &&
          typeof phone !== "string"
        ) {
          return reply.code(400).send({
            success: false,
            message: "Invalid phone number.",
          });
        }
        updates.phone = phone?.trim() || null;
      }

      if (role !== undefined) {
        if (!ALLOWED_ROLES.includes(role)) {
          return reply.code(400).send({
            success: false,
            message: "Role must be admin or staff.",
          });
        }

        if (
          user.id === request.authUser.id &&
          role !== "admin"
        ) {
          return reply.code(400).send({
            success: false,
            message: "You cannot remove your own administrator role.",
          });
        }

        updates.role = role;
      }

      if (Object.keys(updates).length === 0) {
        return reply.code(400).send({
          success: false,
          message: "No valid fields provided for update.",
        });
      }

      await user.update(updates);

      return reply.send({
        success: true,
        message: "User updated successfully.",
        user: publicUser(user),
      });
    } catch (error) {
      fastify.log.error(error, "Failed to update user");

      if (isDuplicateError(error)) {
        return reply.code(409).send({
          success: false,
          message: "Email or phone number is already in use.",
        });
      }

      return reply.code(500).send({
        success: false,
        message: "Failed to update user.",
      });
    }
  });

  // PATCH /api/admin/users/:id/deactivate
  // Deactivate account and revoke all sessions.
  fastify.patch("/:id/deactivate", async (request, reply) => {
    try {
      const user = await User.findOne({
        where: {
          id: request.params.id,
          role: {
            [Op.in]: ALLOWED_ROLES,
          },
        },
      });

      if (!user) {
        return reply.code(404).send({
          success: false,
          message: "User not found.",
        });
      }

      if (user.id === request.authUser.id) {
        return reply.code(400).send({
          success: false,
          message: "You cannot deactivate your own account.",
        });
      }

      if (user.role === "admin" && user.isActive) {
        const activeAdmins = await User.count({
          where: {
            role: "admin",
            isActive: true,
          },
        });

        if (activeAdmins <= 1) {
          return reply.code(400).send({
            success: false,
            message: "You cannot deactivate the last active administrator.",
          });
        }
      }

      await user.update({ isActive: false });
      await revokeUserSessions(user.id);

      return reply.send({
        success: true,
        message: "User deactivated successfully.",
      });
    } catch (error) {
      fastify.log.error(error, "Failed to deactivate user");

      return reply.code(500).send({
        success: false,
        message: "Failed to deactivate user.",
      });
    }
  });

  // PATCH /api/admin/users/:id/reactivate
  fastify.patch("/:id/reactivate", async (request, reply) => {
    try {
      const user = await User.findOne({
        where: {
          id: request.params.id,
          role: {
            [Op.in]: ALLOWED_ROLES,
          },
        },
      });

      if (!user) {
        return reply.code(404).send({
          success: false,
          message: "User not found.",
        });
      }

      await user.update({ isActive: true });

      return reply.send({
        success: true,
        message: "User reactivated successfully.",
        user: publicUser(user),
      });
    } catch (error) {
      fastify.log.error(error, "Failed to reactivate user");

      return reply.code(500).send({
        success: false,
        message: "Failed to reactivate user.",
      });
    }
  });

  // PATCH /api/admin/users/:id/password
  // Set a new password and revoke all existing sessions.
  fastify.patch("/:id/password", async (request, reply) => {
    try {
      const { password } = request.body || {};

      if (
        typeof password !== "string" ||
        password.length < 12
      ) {
        return reply.code(400).send({
          success: false,
          message: "Password must contain at least 12 characters.",
        });
      }

      const user = await User.findOne({
        where: {
          id: request.params.id,
          role: {
            [Op.in]: ALLOWED_ROLES,
          },
        },
      });

      if (!user) {
        return reply.code(404).send({
          success: false,
          message: "User not found.",
        });
      }

      const passwordHash = await hashPassword(password);

      await user.update({ passwordHash });
      await revokeUserSessions(user.id);

      return reply.send({
        success: true,
        message: "Password updated successfully. The user's existing sessions have been revoked.",
      });
    } catch (error) {
      fastify.log.error(error, "Failed to reset user password");

      return reply.code(500).send({
        success: false,
        message: "Failed to reset user password.",
      });
    }
  });
}
