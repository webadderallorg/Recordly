import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { useProxySourceDetails } from "@/components/video-editor/hooks/useProxySourceDetails";
import { PreviewProxyControl } from "@/components/video-editor/layout/PreviewProxyControl";
import { extractFilmstrip } from "@/components/video-editor/timeline/components/filmstrip/frameCache";
import { I18nProvider } from "@/contexts/I18nContext";
import "@/index.css";

const screenPath = location.origin + "/tests/ui/fixtures/proxy-black-intro.webm";
const webcamPath = screenPath + "?camera";

function Fixture() {
	const [open, setOpen] = useState(false);
	const [cached, setCached] = useState<string[]>([]);
	const details = useProxySourceDetails(open, screenPath, webcamPath, 4000);

	useEffect(() => {
		const controller = new AbortController();
		void extractFilmstrip(screenPath, [0, 750, 2000, 3250], controller.signal).then(setCached);
		return () => controller.abort();
	}, []);

	return (
		<main className="p-16">
			<PreviewProxyControl
				sources={[
					{
						id: "screen",
						label: "Main video",
						filmstripPath: screenPath,
						durationMs: 4000,
						thumbnailUrl: details.screen?.image,
						selected: true,
					},
					{
						id: "webcam",
						label: "Webcam",
						filmstripPath: webcamPath,
						thumbnailUrl: details.webcam?.image,
						selected: true,
					},
				]}
				profile="720p"
				ready={false}
				active={false}
				progress={null}
				failed={false}
				disabled={cached.length < 4}
				onOpenChange={setOpen}
				onProfileChange={() => undefined}
				onSelectSource={() => undefined}
				onSelectAll={() => undefined}
				onRegenerate={() => undefined}
				onClick={() => undefined}
				onUseOriginal={() => undefined}
			/>
			<div className="hidden" data-testid="clip-filmstrip">
				{cached.map((image, index) => (
					<img key={index} src={image} alt="" />
				))}
			</div>
		</main>
	);
}

createRoot(document.getElementById("root")!).render(
	<I18nProvider>
		<Fixture />
	</I18nProvider>,
);
