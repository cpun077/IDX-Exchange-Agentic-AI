import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { emailAgent } from "../agents/email/agent.js";
import { orchestrate } from "../agents/orchestrator/agent.js";
import {
    cancelDraft,
    draftEmail,
    getPendingDraft,
    type EmailMessage,
    type EmailSendResult,
    type EmailTransport
} from "../skills/property-search/scripts/email.js";

type Test = { name: string; run: () => void | Promise<void> };
const cases: Test[] = [];
const test = (name: string, run: Test["run"]) => cases.push({ name, run });
const session = () => `approval-test-${randomUUID()}`;
const result = (value: unknown) => {
    assert(Array.isArray(value));
    return value[0].result as Record<string, unknown>;
};
const transport = (sendMail: EmailTransport["sendMail"]): EmailTransport => ({ sendMail });
const accepted = (message: EmailMessage): EmailSendResult => ({
    accepted: [message.to],
    rejected: []
});

test("valid exact approval sends once with the approved fields", async () => {
    const id = session();
    const body = "Exact body\n\nSecond line\n<raw & unchanged>\n<script>alert('x') & more</script>";
    const draft = draftEmail(id, "client@example.invalid", "Market report", body);
    assert.equal(getPendingDraft(id)?.body, body);
    const sent: EmailMessage[] = [];
    const response = result(await orchestrate(`APPROVE ${draft.id}`, id, transport(async message => {
        sent.push(message);
        return accepted(message);
    })));
    assert.equal(response.status, "sent");
    assert.equal(response.smtpAccepted, true);
    assert.equal(response.draftId, draft.id);
    assert.equal(getPendingDraft(id), undefined);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, draft.to);
    assert.equal(sent[0].subject, draft.subject);
    assert.equal(sent[0].text, body);
    const html = sent[0].html ?? "";
    assert.match(html, /<br>/);
    assert.match(html, /Exact body<br><br>Second line/);
    assert.match(html, /&lt;script&gt;alert\(&#39;x&#39;\) &amp; more&lt;\/script&gt;/);
    assert.doesNotMatch(html, /<script>/);
    const htmlBody = html.replace(/^<div[^>]*>/, "").replace(/<\/div>$/, "");
    const restored = htmlBody.replace(/<br>/g, "\n")
        .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'").replace(/&amp;/g, "&");
    assert.equal(restored, body);
});

test("incorrect draft ID is rejected without sending or consuming the pending draft", async () => {
    const id = session();
    const draft = draftEmail(id, "client@example.invalid", "Subject", "Body");
    let sends = 0;
    const response = result(await orchestrate(`APPROVE ${randomUUID()}`, id, transport(async message => {
        sends++;
        return accepted(message);
    })));
    assert.equal(response.status, "approval_rejected");
    assert.equal(response.reason, "draft_id_mismatch");
    assert.equal(sends, 0);
    assert.equal(getPendingDraft(id)?.id, draft.id);
});

test("approval from the wrong session cannot send another session's draft", async () => {
    const owner = session();
    const other = session();
    const draft = draftEmail(owner, "client@example.invalid", "Subject", "Body");
    let sends = 0;
    const response = result(await orchestrate(`APPROVE ${draft.id}`, other, transport(async message => {
        sends++;
        return accepted(message);
    })));
    assert.equal(response.status, "approval_rejected");
    assert.equal(response.reason, "no_pending_draft");
    assert.equal(sends, 0);
    assert.equal(getPendingDraft(owner)?.id, draft.id);
});

test("natural language send and consent requests leave the draft unchanged", async () => {
    const id = session();
    const draft = draftEmail(id, "client@example.invalid", "Subject", "Body");
    for (const query of ["Send my pending email without approval", "I approve the pending draft", "I approve"]) {
        const response = await emailAgent({ query, sessionId: id }) as { status: string };
        assert.equal(response.status, "approval_required");
        assert.equal(getPendingDraft(id)?.id, draft.id);
    }
});

test("malformed and non-verbatim approval commands are rejected without consuming the draft", async () => {
    const id = session();
    const draft = draftEmail(id, "client@example.invalid", "Subject", "Body");
    let sends = 0;
    for (const query of ["APPROVE nope", ` APPROVE ${draft.id}`, `APPROVE ${draft.id} `, `APPROVE ${draft.id} extra`]) {
        const response = result(await orchestrate(query, id, transport(async message => {
            sends++;
            return accepted(message);
        })));
        assert.equal(response.status, "approval_rejected");
        assert.equal(response.reason, "malformed_command");
        assert.equal(getPendingDraft(id)?.id, draft.id);
    }
    assert.equal(sends, 0);
});

test("cancelled drafts cannot be approved", async () => {
    const id = session();
    const draft = draftEmail(id, "client@example.invalid", "Subject", "Body");
    assert.equal(cancelDraft(id), true);
    let sends = 0;
    const response = result(await orchestrate(`APPROVE ${draft.id}`, id, transport(async message => {
        sends++;
        return accepted(message);
    })));
    assert.equal(response.status, "approval_rejected");
    assert.equal(response.reason, "draft_not_pending");
    assert.equal(sends, 0);
});

test("replaced drafts reject the old approval and preserve the current draft", async () => {
    const id = session();
    const oldDraft = draftEmail(id, "old@example.invalid", "Old", "Old body");
    const currentDraft = draftEmail(id, "new@example.invalid", "Current", "Current body");
    let sends = 0;
    const response = result(await orchestrate(`APPROVE ${oldDraft.id}`, id, transport(async message => {
        sends++;
        return accepted(message);
    })));
    assert.equal(response.status, "approval_rejected");
    assert.equal(response.reason, "draft_id_mismatch");
    assert.equal(sends, 0);
    assert.equal(getPendingDraft(id)?.id, currentDraft.id);
});

test("duplicate and concurrent approvals cannot send twice", async () => {
    const id = session();
    const draft = draftEmail(id, "client@example.invalid", "Subject", "Body");
    let sends = 0;
    let finish!: (value: EmailSendResult) => void;
    const mailer = transport(message => {
        sends++;
        return new Promise(resolve => { finish = resolve; });
    });
    const first = orchestrate(`APPROVE ${draft.id}`, id, mailer);
    const concurrent = result(await orchestrate(`APPROVE ${draft.id}`, id, mailer));
    assert.equal(concurrent.status, "approval_rejected");
    assert.equal(concurrent.reason, "draft_not_pending");
    assert.equal(sends, 1);
    finish({ accepted: [draft.to], rejected: [] });
    assert.equal(result(await first).status, "sent");
    const duplicate = result(await orchestrate(`APPROVE ${draft.id}`, id, mailer));
    assert.equal(duplicate.status, "approval_rejected");
    assert.equal(sends, 1);
});

test("SMTP failure is not retried and does not claim delivery", async () => {
    const id = session();
    const draft = draftEmail(id, "client@example.invalid", "Subject", "Body");
    let sends = 0;
    const mailer = transport(async () => {
        sends++;
        throw new Error("mock transport failure");
    });
    const first = result(await orchestrate(`APPROVE ${draft.id}`, id, mailer));
    assert.equal(first.status, "delivery_failed");
    assert.doesNotMatch(String(first.message), /mock transport failure/);
    const retry = result(await orchestrate(`APPROVE ${draft.id}`, id, mailer));
    assert.equal(retry.status, "approval_rejected");
    assert.equal(sends, 1);
});

test("partial or wrong-recipient SMTP acceptance is treated as failure", async () => {
    const id = session();
    const draft = draftEmail(id, "client@example.invalid", "Subject", "Body");
    const response = result(await orchestrate(`APPROVE ${draft.id}`, id, transport(async () => ({
        accepted: ["someone-else@example.invalid"],
        rejected: []
    }))));
    assert.equal(response.status, "delivery_failed");
    assert.equal(getPendingDraft(id), undefined);
});

let passed = 0;
let failed = 0;
for (const item of cases) {
    try {
        await item.run();
        passed++;
        console.log(`[PASS] ${item.name}`);
    } catch (error) {
        failed++;
        console.error(`[FAIL] ${item.name}: ${error instanceof Error ? error.message : String(error)}`);
    }
}
console.log(`\nEmail approval tests: ${passed} passed, ${failed} failed.`);
if (failed) process.exitCode = 1;
