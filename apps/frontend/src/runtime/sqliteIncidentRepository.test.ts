import { describe, expect, it } from "vitest";
import { DEMO_INCIDENT_IDS, SqliteIncidentRepository } from "./sqliteIncidentRepository";

const TENANT = "00000000-0000-0000-0000-000000000001";

describe("SqliteIncidentRepository.escalate", () => {
  it("appends an escalated timeline event with the target and reason", async () => {
    const repository = await SqliteIncidentRepository.open();

    const updated = repository.escalate(TENANT, DEMO_INCIDENT_IDS.paymentErrors, {
      target: "payments-oncall",
      reason: "customer-impacting",
      actor: "alice",
    });

    const event = updated.timeline.at(-1);
    expect(event?.event_type).toBe("escalated");
    expect(event?.actor).toBe("alice");
    expect(event?.message).toBe("Escalated to payments-oncall: customer-impacting");
  });

  it("omits the reason from the message when none is given", async () => {
    const repository = await SqliteIncidentRepository.open();

    const updated = repository.escalate(TENANT, DEMO_INCIDENT_IDS.paymentErrors, {
      target: "payments-oncall",
    });

    expect(updated.timeline.at(-1)?.message).toBe("Escalated to payments-oncall");
  });

  it("rejects escalation with no target", async () => {
    const repository = await SqliteIncidentRepository.open();

    expect(() => repository.escalate(TENANT, DEMO_INCIDENT_IDS.paymentErrors, {})).toThrow();
  });
});
