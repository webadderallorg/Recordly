export type Permission = "read" | "edit" | "export" | "capture" | "demo" | "share" | "trash";
export type Scope = "read" | "edit" | "capture" | "full" | `custom:${string}`;
export function scopeForPermissions(selected: ReadonlySet<Permission>): Scope | null;
export function permissionsForScope(scope: unknown): Set<Permission>;
export function allowsEditorRequest(
	scope: Scope,
	request: { kind: string; edit?: { action: string; op?: string } },
): boolean;
