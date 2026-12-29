import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App.tsx";
import { AppErrorBoundary } from "./components/feedback/AppErrorBoundary";
import { I18nProvider } from "./contexts/I18nContext.tsx";
import { ThemeProvider } from "./contexts/ThemeContext.tsx";
import { installAppIcon } from "./lib/appIcon";
import { installFeedbackDiagnostics } from "./lib/feedback/diagnostics";
import "./lib/uiMotion";
import "./index.css";

installAppIcon();
installFeedbackDiagnostics();

document.documentElement.dataset.platform = /mac/i.test(navigator.platform) ? "macos" : "other";

// The capture picker covers whole displays, so it must never paint the app background.
if (new URLSearchParams(window.location.search).get("windowType") === "capture-picker") {
	document.documentElement.style.background = "transparent";
	document.body.style.background = "transparent";
}

ReactDOM.createRoot(document.getElementById("root")!).render(
	<React.StrictMode>
		<ThemeProvider>
			<I18nProvider>
				<AppErrorBoundary>
					<App />
				</AppErrorBoundary>
			</I18nProvider>
		</ThemeProvider>
	</React.StrictMode>,
);
