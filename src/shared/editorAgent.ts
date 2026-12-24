import type { AnnotationRegion } from "../components/video-editor/types";

export type CheckpointRequest = { project: string } & (
	| { op: "save"; label: string; snapshot: unknown; reviewId?: string; attemptId?: string }
	| {
			op: "discard_attempt" | "accept_attempt";
			currentPath?: string;
			reviewId: string;
			attemptId: string;
	  }
	| { op: "list" }
	| { op: "restore"; id: string }
);
export type WorkflowEdit = { action: "workflow" } & (
	| { op: "save_checkpoint"; label: string }
	| { op: "begin_review"; label: string; reviewId: string }
	| {
			op: "review_changes" | "accept_changes" | "reject_changes" | "rewind_conversation";
			reviewId: string;
	  }
	| { op: "restore_checkpoint"; checkpointId: string }
	| { op: "apply_preset"; id: string }
	| {
			op:
				| "undo_edit"
				| "redo_edit"
				| "list_checkpoints"
				| "list_presets"
				| "share_status"
				| "request_share";
	  }
);
type Edit =
	| WorkflowEdit
	| import("../components/video-editor/hooks/agentBatch").AgentBatchEdit
	| import("../components/video-editor/hooks/agentEffects").AgentEffectsEdit
	| import("../components/video-editor/hooks/agentTimeline").AgentTimelineEdit
	| import("../components/video-editor/hooks/agentCaptions").AgentCaptionsEdit
	| { action: "panel"; panel: "scene" | "cursor" | "export" | "close_export" }
	| { action: "open"; name: string }
	| { action: "playback"; play: boolean }
	| { action: "wallpaper"; id: string }
	| { action: "padding"; percent: number }
	| { action: "radius"; percent: number }
	| {
			action: "cursor";
			style?: string;
			effect?: import("../components/video-editor/types").CursorClickEffectStyle;
	  }
	| { action: "split"; atMs: number }
	| { action: "trim"; id: string; startMs: number; endMs: number }
	| { action: "mute"; id: string; muted: boolean }
	| { action: "delete_clip"; id: string }
	| { action: "remove_overlay"; id: string }
	| { action: "auto_zoom"; depth?: import("../components/video-editor/types").ZoomDepth }
	| {
			action: "drag";
			durationMs: number;
			target:
				| { kind: "padding" | "radius"; percent: number }
				| { kind: "overlay"; id: string; x: number; y: number }
				| { kind: "overlay_time"; id: string; startMs: number };
	  }
	| { action: "add_overlays"; regions: AnnotationRegion[] };

type EditorCommand =
	| { kind: "inspect" }
	| { kind: "open"; name: string; background?: boolean }
	| import("../components/video-editor/hooks/agentPreview").AgentPreviewCommand
	| { kind: "edit"; revision: string; edit: Edit }
	| import("../components/video-editor/hooks/agentExport").AgentExportCommand;

export type EditorRequest = EditorCommand & { root: string; conversationId?: string };
export type EditorListener = (command: EditorRequest, isActive: () => boolean) => Promise<unknown>;
export type AgentClient = keyof typeof import("./agentClients").agentClients;
export type Scope = import("../../services/recordly-mcp/permissions.mjs").Scope;
export type AgentAction = {
	client: AgentClient;
	op: "connect" | "disconnect" | "test";
	scope: Scope;
};
export type Connection = { command: string; args: string[]; env: Record<string, string> };
export type AgentStatus = {
	needsRepair?: AgentClient[];
	clients: Partial<Record<AgentClient, Scope>>;
	error?: string;
	tested?: number;
	manual?: Connection;
	cliCommand?: string;
	captureSupported: boolean;
};
