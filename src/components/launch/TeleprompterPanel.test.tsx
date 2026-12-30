import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { I18nProvider } from "@/contexts/I18nContext";
import { HudInteractionContext } from "./contexts/HudInteractionContext";
import { TeleprompterPanel } from "./TeleprompterPanel";
import { DEFAULT_TELEPROMPTER_SETTINGS } from "./teleprompter";

afterEach(() => vi.unstubAllGlobals());

it.each([
	"",
	"  \n",
])("allows finishing an empty script while disabling playback (%j)", (script) => {
	vi.stubGlobal("window", { localStorage: { getItem: () => "en" } });
	const html = renderToStaticMarkup(
		<I18nProvider>
			<HudInteractionContext.Provider
				value={{ onMouseEnter: vi.fn(), onMouseLeave: vi.fn() }}
			>
				<TeleprompterPanel
					setDragging={vi.fn()}
					settings={{ ...DEFAULT_TELEPROMPTER_SETTINGS, enabled: true, script }}
					onChange={vi.fn()}
					recording={false}
					paused={false}
					microphoneEnabled={false}
				/>
			</HudInteractionContext.Provider>
		</I18nProvider>,
	);
	const buttons = html.match(/<button\b[^>]*>.*?<\/button>/gs) ?? [];
	const done = buttons.find((button) => button.includes("Done"));
	expect(done).toBeDefined();
	expect(done).not.toContain(" disabled=");
	expect(buttons.find((button) => button.includes('aria-label="Play"'))).toContain(" disabled=");
});
