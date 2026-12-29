import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
	type Permission,
	permissionsForScope,
	type Scope,
	scopeForPermissions,
} from "../../../../services/recordly-mcp/permissions.mjs";

const presets = {
	read: "View only",
	edit: "View, edit and export",
	capture: "Record only",
	full: "Full access",
};
const labels: Record<Permission, string> = {
	read: "View projects and media",
	edit: "Create and edit projects",
	export: "Export video, audio and captions",
	capture: "Record screens and windows",
	demo: "Record browser demos",
	share: "Request sharing and view approved links",
	trash: "Move projects to Trash",
};

export function AgentPermissions({
	scope,
	captureSupported,
	busy,
	onChange,
}: {
	scope: Scope | null;
	captureSupported: boolean;
	busy: boolean;
	onChange: (value: Scope | null) => void;
}) {
	const selected = permissionsForScope(scope);
	const custom = !scope || scope.startsWith("custom:");
	function toggle(key: Permission, enabled: boolean) {
		if (!captureSupported) selected.delete("capture");
		if (enabled) selected.add(key);
		else {
			selected.delete(key);
			if (key === "read") {
				for (const permission of selected)
					if (permission !== "capture") selected.delete(permission);
			}
			if (key === "edit") selected.delete("demo");
		}
		onChange(scopeForPermissions(selected));
	}
	return (
		<div className="flex flex-col gap-2">
			<div className="flex items-center justify-between gap-2">
				<span className="font-semibold">Permissions</span>
				<Select
					aria-label="Permission preset"
					className="w-auto"
					disabled={busy}
					value={custom ? "custom" : scope}
					onValueChange={(value) => {
						if (Object.keys(presets).includes(value)) onChange(value as Scope);
					}}
				>
					<SelectTrigger className="h-8 gap-2 text-xs">
						<SelectValue />
					</SelectTrigger>
					<SelectContent className="min-w-60">
						{custom && <SelectItem value="custom">Custom</SelectItem>}
						{Object.entries(presets)
							.filter(([id]) => id !== "capture" || captureSupported)
							.map(([id, label]) => (
								<SelectItem key={id} value={id}>
									{label}
								</SelectItem>
							))}
					</SelectContent>
				</Select>
			</div>
			<div className="divide-y divide-separator rounded-xl border border-separator bg-default/30 px-3">
				{(Object.keys(labels) as Permission[]).map((key) => {
					if (key === "capture" && !captureSupported) return null;
					const requires =
						key === "demo"
							? "edit"
							: key === "capture" || key === "read"
								? null
								: "read";
					const unavailable = requires && !selected.has(requires);
					return (
						<div
							key={key}
							className="flex min-h-10 items-center justify-between gap-3 py-1"
						>
							<span className={unavailable ? "text-muted-foreground" : ""}>
								{labels[key]}
							</span>
							<Switch
								aria-label={labels[key]}
								size="sm"
								checked={selected.has(key)}
								disabled={busy || !!unavailable}
								onCheckedChange={(enabled) => toggle(key, enabled)}
							/>
						</div>
					);
				})}
			</div>
			{!scope ? (
				<p role="status" className="text-xs text-warning">
					Choose at least one permission.
				</p>
			) : (
				<p className="text-xs leading-relaxed text-muted-foreground">
					{selected.has("read")
						? "Applies to your entire library. Agents can see project frames."
						: "Existing projects stay private."}{" "}
					{selected.has("share") && "Uploads require your approval in Recordly."}
				</p>
			)}
		</div>
	);
}
