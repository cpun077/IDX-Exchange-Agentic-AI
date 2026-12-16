import nodemailer from "nodemailer";
import { randomUUID } from "node:crypto";

export type EmailDraft = {
    id: string;
    sessionId: string;
    to: string;
    subject: string;
    body: string;
    status: "pending_approval" | "sending" |
            "sent" | "cancelled" | "failed";
};

export type EmailMessage = { from?: string; to: string; subject: string; text: string; html?: string };
export type EmailSendResult = { accepted: unknown[]; rejected: unknown[] };
export type EmailTransport = {
    sendMail(message: EmailMessage): Promise<EmailSendResult>;
};

export type ApprovalResult =
    | { status: "approval_rejected"; reason: "malformed_command" | "no_pending_draft" | "draft_id_mismatch" | "draft_not_pending" }
    | { status: "sent"; draftId: string; recipient: string; subject: string; smtpAccepted: true }
    | { status: "delivery_failed"; draftId: string; message: string };

const drafts = new Map<string, EmailDraft>();

const transporter = nodemailer.createTransport({
    service: "gmail",
    auth: {
        user: process.env.EMAIL_USER,
        pass: process.env.EMAIL_PASSWORD
    }
}) as unknown as EmailTransport;

const approvalPattern = /^APPROVE ([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/;
const escapeHtml = (text: string) => text.replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
}[char]!));
const renderHtml = (text: string) =>
    `<div style="font-family: Arial, sans-serif; white-space: pre-wrap">${escapeHtml(text).replace(/\r\n|\r|\n/g, "<br>")}</div>`;

export function draftEmail(
    sessionId: string,
    to: string,
    subject: string,
    body: string
): EmailDraft {
    if (drafts.get(sessionId)?.status === "sending") {
        throw new Error("An email is currently being sent.");
    }

    const draft: EmailDraft = {
        id: randomUUID(),
        sessionId,
        to,
        subject,
        body,
        status: "pending_approval"
    };

    drafts.set(sessionId, draft);
    return { ...draft };
}

export function getPendingDraft(sessionId: string): EmailDraft | undefined {
    const draft = drafts.get(sessionId);
    
    return draft?.status === "pending_approval" ? { ...draft } : undefined;
}

export function cancelDraft(sessionId: string): boolean {
    const draft = drafts.get(sessionId);

    if (!draft || draft.status !== "pending_approval") {
        return false;
    }

    draft.status = "cancelled";
    return true;
}

export async function sendApprovedEmail(
    sessionId: string,
    query: string,
    mailer: EmailTransport = transporter
): Promise<ApprovalResult> {
    const match = approvalPattern.exec(query);
    if (!match) return { status: "approval_rejected", reason: "malformed_command" };

    const draft = drafts.get(sessionId);
    if (!draft || draft.sessionId !== sessionId) {
        return { status: "approval_rejected", reason: "no_pending_draft" };
    }
    if (match[1] !== draft.id) {
        return { status: "approval_rejected", reason: "draft_id_mismatch" };
    }
    if (draft.status !== "pending_approval") {
        return { status: "approval_rejected", reason: "draft_not_pending" };
    }

    // Change state before yielding so concurrent approvals cannot start a second send.
    draft.status = "sending";

    try {
        const result = await mailer.sendMail({
            from: process.env.EMAIL_USER,
            to: draft.to,
            subject: draft.subject,
            text: draft.body,
            html: renderHtml(draft.body)
        });

        const accepted = Array.isArray(result.accepted) && result.accepted.some(item => {
            const address = typeof item === "string"
                ? item
                : item && typeof item === "object" && "address" in item
                    ? String(item.address)
                    : "";
            return address.toLowerCase() === draft.to.toLowerCase();
        });
        const rejected = Array.isArray(result.rejected) && result.rejected.length > 0;
        if (!accepted || rejected) {
            draft.status = "failed";
            return {
                status: "delivery_failed",
                draftId: draft.id,
                message: "SMTP acceptance could not be confirmed. Delivery was not retried."
            };
        }

        draft.status = "sent";
        return {
            status: "sent",
            draftId: draft.id,
            recipient: draft.to,
            subject: draft.subject,
            smtpAccepted: true
        };

    } catch {
        draft.status = "failed";
        return {
            status: "delivery_failed",
            draftId: draft.id,
            message: "Delivery could not be confirmed. It was not retried; verify delivery before taking further action."
        };
    }
}
