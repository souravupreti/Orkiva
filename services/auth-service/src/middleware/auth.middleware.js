import jwt from "jsonwebtoken";
import { env } from "../config/env.js";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const authenticate = (req, res, next) => {
  try {
    // Get authorization header
    const authHeader = req.headers.authorization;

    if (!authHeader) {
      return res.status(401).json({
        success: false,
        message: "Access token is required"
      });
    }

    // Extract token
    const parts = authHeader.trim().split(/\s+/);

    if (parts.length !== 2 || parts[0] !== "Bearer" || !parts[1]) {
      return res.status(401).json({
        success: false,
        message: "Invalid authorization format"
      });
    }

    const token = parts[1];

    // Verify token
    const decoded = jwt.verify(token, env.jwtSecret, {
      issuer: "orkiva-auth",
      algorithms: ["HS256"]
    });

    if (typeof decoded?.sub !== "string" || !UUID_PATTERN.test(decoded.sub)) {
      return res.status(401).json({
        success: false,
        message: "Invalid or expired access token"
      });
    }

    // Attach user information to request
    req.user = {
      id: decoded.sub
    };

    next();

  } catch (error) {
    return res.status(401).json({
      success: false,
      message: "Invalid or expired access token"
    });
  }
};