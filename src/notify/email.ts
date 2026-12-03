import { config } from "../config";
import { sendMail } from "../graph";
import { DetectedEvent, Route } from "../types";
import { mailHtml, subjectOf } from "./render";

export async function notifyEmail(ev: DetectedEvent, route: Route): Promise<void> {
  if (!route.emailRecipients.length) return;
  const sender = config.mailSender;
  if (!sender) throw new Error("MAIL_SENDER ist nicht gesetzt – E-Mail-Versand nicht möglich.");
  await sendMail(sender, route.emailRecipients, subjectOf(ev), mailHtml(ev));
}
