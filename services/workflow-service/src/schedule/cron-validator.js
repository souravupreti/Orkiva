import { CronExpressionParser } from "cron-parser";

export const isValidTimezone = (timezone) => {
  if (typeof timezone !== "string" || !timezone.trim()) {
    return false;
  }

  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone.trim() });
    return true;
  } catch {
    return false;
  }
};

export const validateScheduleConfig = ({ cron, timezone = "UTC" }) => {
  if (typeof cron !== "string" || !cron.trim()) {
    throw new Error("Cron expression is required");
  }

  const normalizedCron = cron.trim();
  const normalizedTimezone =
    typeof timezone === "string" && timezone.trim() ? timezone.trim() : "UTC";

  if (!isValidTimezone(normalizedTimezone)) {
    throw new Error(`Invalid IANA timezone: ${normalizedTimezone}`);
  }

  try {
    const parsed = CronExpressionParser.parse(normalizedCron, {
      tz: normalizedTimezone
    });
    return {
      cron: normalizedCron,
      timezone: normalizedTimezone,
      nextRunAt: parsed.next().toDate()
    };
  } catch (error) {
    throw new Error(
      `Invalid cron expression "${normalizedCron}": ${error?.message || String(error)}`
    );
  }
};

export const getNextRunAt = (cron, timezone = "UTC") => {
  const parsed = CronExpressionParser.parse(cron, { tz: timezone });
  return parsed.next().toDate();
};
