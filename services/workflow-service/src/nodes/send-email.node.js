import crypto from "node:crypto";
import nodemailer from "nodemailer";
import { z } from "zod";
import { env } from "../config/env.js";
import { logger } from "../config/logger.js";
import { interpolateTemplate } from "../engine/template-interpolator.js";
import { getDecryptedCredential } from "../credentials/credential-service.js";
import { scrubSecret } from "./llm.node.js";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const emailAddressSchema = z.string().trim().email().max(254);

const smtpCredentialSchema = z.object({
  host: z.string().trim().min(1).max(255),
  port: z.coerce.number().int().min(1).max(65535),
  secure: z.boolean().optional(),
  user: z.string().trim().min(1).max(254),
  pass: z.string().min(1).max(500)
});

const sendMockEmail = (email) => {
  const messageId = `mock_${crypto.randomUUID()}`;
  logger.info(
    { provider: "mock", messageId, to: email.to, subject: email.subject },
    "Mock email dispatched"
  );

  return {
    success: true,
    provider: "mock",
    messageId,
    from: email.from,
    to: email.to,
    subject: email.subject,
    body: email.body,
    sentAt: new Date().toISOString()
  };
};

const sendSmtpEmail = async (email, { credentialId, organizationId, transportFactory }) => {
  if (!credentialId) {
    throw new Error('credentialId is required for email provider "smtp"');
  }

  if (!organizationId) {
    throw new Error("Organization context is required to resolve SMTP credential");
  }

  const credential = await getDecryptedCredential(credentialId, organizationId);
  const parsedCred = smtpCredentialSchema.safeParse(credential.data ?? {});

  if (!parsedCred.success) {
    const fields = parsedCred.error.issues
      .map((issue) => issue.path.join(".") || "credential")
      .join(", ");
    throw new Error(`Invalid SMTP credential payload (missing/invalid: ${fields})`);
  }

  const smtp = parsedCred.data;
  const fromAddress =
    email.from ||
    (emailAddressSchema.safeParse(smtp.user).success
      ? smtp.user
      : env.defaultEmailFrom);

  const createTransport = transportFactory || nodemailer.createTransport;
  const transporter = createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.secure ?? smtp.port === 465,
    auth: {
      user: smtp.user,
      pass: smtp.pass
    },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000
  });

  try {
    const info = await transporter.sendMail({
      from: fromAddress,
      to: email.to,
      subject: email.subject,
      text: email.body
    });

    const messageId = info?.messageId || `smtp_${crypto.randomUUID()}`;
    logger.info(
      { provider: "smtp", messageId, to: email.to, subject: email.subject },
      "SMTP email dispatched"
    );

    return {
      success: true,
      provider: "smtp",
      messageId,
      from: fromAddress,
      to: email.to,
      subject: email.subject,
      body: email.body,
      sentAt: new Date().toISOString()
    };
  } catch (error) {
    throw new Error(
      `SMTP send failed: ${scrubSecret(error?.message || String(error), smtp.pass)}`
    );
  } finally {
    if (typeof transporter?.close === "function") {
      transporter.close();
    }
  }
};

export const sendEmailNode = {
  type: "action.send_email",
  category: "action",
  name: "Send Email",
  description: "Sends an email using configured transport (defaults to mock dev transport)",

  configSchema: z
    .object({
      provider: z.enum(["mock", "smtp"]).default("mock"),
      credentialId: z
        .string()
        .regex(UUID_PATTERN, "Invalid credential ID format")
        .optional(),
      to: z.string().trim().min(1),
      subject: z.string().trim().min(1).max(300),
      body: z.string().min(1).max(50000),
      from: z.string().trim().min(1).max(254).optional()
    })
    .superRefine((cfg, ctx) => {
      if (cfg.provider === "smtp" && !cfg.credentialId) {
        ctx.addIssue({
          code: "custom",
          message: 'credentialId is required when provider is "smtp"',
          path: ["credentialId"]
        });
      }
    }),

  async execute(config, context, runtime = {}) {
    const provider = config.provider || "mock";
    const to = interpolateTemplate(config.to, context).trim();
    const subject = interpolateTemplate(config.subject, context).trim();
    const body = interpolateTemplate(config.body, context);
    const explicitFrom = config.from
      ? interpolateTemplate(config.from, context).trim()
      : "";

    const toCheck = emailAddressSchema.safeParse(to);
    if (!toCheck.success) {
      throw new Error(`Invalid recipient email address: ${to || "(empty)"}`);
    }

    if (explicitFrom && !emailAddressSchema.safeParse(explicitFrom).success) {
      throw new Error(`Invalid sender email address: ${explicitFrom}`);
    }

    if (!subject) {
      throw new Error("Email subject cannot be empty after interpolation");
    }

    if (provider === "smtp") {
      return await sendSmtpEmail(
        {
          to: toCheck.data,
          from: explicitFrom || undefined,
          subject,
          body
        },
        {
          credentialId: config.credentialId,
          organizationId: runtime?.organizationId,
          transportFactory: runtime?.transportFactory
        }
      );
    }

    return sendMockEmail({
      to: toCheck.data,
      from: explicitFrom || env.defaultEmailFrom,
      subject,
      body
    });
  }
};
