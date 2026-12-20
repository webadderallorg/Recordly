import { useEffect } from "react";
import { ShortcutsProvider } from "../../contexts/ShortcutsContext";
import { loadAllCustomFonts } from "../../lib/customFonts";
import { AnnouncementDialog } from "../announcements/AnnouncementDialog";
import { LiveAnnouncementNotifications } from "../announcements/LiveAnnouncementNotifications";
import type { PreparedProject } from "./project/useInitialEditorSource";
import { ShortcutsConfigDialog } from "./ShortcutsConfigDialog";
import VideoEditor from "./VideoEditor";

export default function EditorWindow({
	preparedProject,
	shareAfterOpen,
	importedMediaPath,
	onProjectReady,
}: {
	preparedProject?: PreparedProject;
	shareAfterOpen?: string;
	importedMediaPath?: string;
	onProjectReady?: (error: string | null) => void;
}) {
	useEffect(() => {
		loadAllCustomFonts().catch((error) => {
			console.error("Failed to load custom fonts:", error);
		});
	}, []);

	return (
		<>
			<ShortcutsProvider>
				<VideoEditor
					preparedProject={preparedProject}
					shareAfterOpen={shareAfterOpen}
					importedMediaPath={importedMediaPath}
					onProjectReady={onProjectReady}
				/>
				<ShortcutsConfigDialog />
			</ShortcutsProvider>
			<AnnouncementDialog audience="editor" />
			<LiveAnnouncementNotifications audience="editor" />
		</>
	);
}
