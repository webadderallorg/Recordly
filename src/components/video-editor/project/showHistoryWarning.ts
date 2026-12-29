import { toast } from "@/components/ui/toast";

// A save can finish after the editor has switched projects. Identify the
// saved file without changing the active project's state.
export function showHistoryWarning(result: { success: boolean; warning?: string; path?: string }) {
	if (!result.success || !result.warning) return;
	const name = result.path?.split(/[\\/]/).pop();
	toast.warning(name || result.warning, {
		id: `project-history-warning-${result.path ?? ""}`,
		description: name ? result.warning : undefined,
	});
}
