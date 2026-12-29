// Import once at each renderer entry point, including standalone previews.
import { installButtonMotion } from "./buttonMotion";
import { installPointerFocusGuard } from "./pointerFocus";
import { springTiming } from "./uiSpring";

document.documentElement.style.setProperty(
	"--ui-spring",
	`${springTiming.duration}ms ${springTiming.easing}`,
);
const removeButtonMotion = installButtonMotion();
const removePointerFocusGuard = installPointerFocusGuard();
import.meta.hot?.dispose(removeButtonMotion);
import.meta.hot?.dispose(removePointerFocusGuard);
