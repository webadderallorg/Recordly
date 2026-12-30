import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { RecordingControls } from "./RecordingControls";

vi.mock("@/contexts/I18nContext", () => ({
	useScopedT: () => (key: string, _fallback?: string, values?: { value: string }) =>
		values?.value ?? key,
}));

it.each([true, false])("shows the locked system audio state while recording (%s)", (enabled) => {
	const html = renderToStaticMarkup(
		<RecordingControls
			paused={false}
			systemAudioEnabled={enabled}
			elapsed={5}
			onPauseResume={() => undefined}
			onStopRecording={() => undefined}
			onCancelRecording={() => undefined}
			formatTime={String}
		/>,
	);
	expect(html).toContain('title="recording.systemAudioToggleDisabledTip"');
	expect(html).toContain(enabled ? 'aria-label="recording.on"' : 'aria-label="recording.off"');
});
