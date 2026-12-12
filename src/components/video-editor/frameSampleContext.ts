import { createContext } from "react";

/** Reads the current preview frame as RGBA pixels. Null (the default) means no editor is open. */
export const FrameSampleContext = createContext<(() => Uint8ClampedArray | null) | null>(null);
