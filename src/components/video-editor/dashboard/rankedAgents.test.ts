import { expect, it } from "vitest";
import { agentClients } from "@/shared/agentClients";
import { rankedAgents } from "./rankedAgents";

it("labels fallback choices as suggestions, never as local installations", () => {
	const groups = rankedAgents({ clients: {} }, []);
	expect(groups.map((g) => g.key)).toEqual(["suggested", "other"]);
	expect(groups[0].ids).toHaveLength(4);
	expect(groups.flatMap((g) => g.ids).sort()).toEqual(Object.keys(agentClients).sort());
});
it("separates saved grants from detected tools without padding or duplicating them", () => {
	const groups = rankedAgents(
		{ clients: { zed: "edit", cursor: "read" }, needsRepair: ["zed"] },
		["cursor", "codex", "amp"],
	);
	expect(groups[0]).toEqual({ key: "configured", ids: ["zed"] });
	expect(groups[1]).toEqual({ key: "detected", ids: ["cursor", "codex", "amp"] });
	expect(groups[2].key).toBe("other");
	expect(groups.flatMap((g) => g.ids).sort()).toEqual(Object.keys(agentClients).sort());
});
