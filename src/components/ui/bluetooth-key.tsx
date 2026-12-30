// Bluetooth Key by @theutkarshmail, adapted for noninteractive shortcut overlays.
// https://21st.dev/@theutkarshmail/components/bluetooth-key
import { useId } from "react";

// Static, scoped resting state. Only the animation keyframes were supplied.
// Keep styles inside the SVG so the exact same element works in exported frames.
const keyStyles = `
.bt-key { position:relative; width:200px; height:200px; user-select:none; pointer-events:none }
.bt-key .wrap, .bt-key .button, .bt-key .inner, .bt-key .bg, .bt-key .noise, .bt-key .corner {position:absolute;display:block;inset:0}
.bt-key input {display:none}
.bt-key .bg {inset:2px; border-radius:44px; background:#151517; overflow:hidden;
 box-shadow:inset 0 -2px 0 -1px #a0a0a04d,inset 0 0 5px 1px black,inset 0 0 0 1px black}
.bt-key .shine-1, .bt-key .shine-2 {position:absolute;inset:0;background:linear-gradient(115deg,#ffffff45,transparent 35%)}
.bt-key .shine-2 {transform:rotate(180deg)}
.bt-key .button {appearance:none; margin:0; padding:0; border:0; width:auto; height:auto; opacity:1; inset:7px 7px 9px; border-radius:39px; z-index:1; overflow:hidden;
 background:linear-gradient(170deg,#49494c,#242426 48%,#121213);
 box-shadow:inset 0 1px 1px #ffffff66,inset 0 -6px 1px -4px #ffffff1a,inset 0 -15px 6px -8px #ffffff1a,0 3px 4px #0009}
.bt-key .corner {border-radius:inherit; background:linear-gradient(118deg,#ffffff29,transparent 28%,transparent 70%,#0003)}
.bt-key .inner {inset:6px 8px 16px; border-radius:33px;
 background:linear-gradient(165deg,#28282b,#39393c 85%);box-shadow:inset 0 1px 1px #ffffff42,0 2px 2px #0007}
.bt-key .inner svg {position:absolute; inset:16%; width:68%; height:68%; overflow:visible}
.bt-key .noise {z-index:2; opacity:.048; border-radius:43px; overflow:hidden}
.bt-key .led {display:none}
`;

export function BluetoothKey({ label = "Bluetooth" }: { label?: string }) {
	const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "") + "-";
	const bluetooth = label.toLowerCase() === "bluetooth";
	return (
		<div className="bt-key" style={{ width: 200, height: 200 }}>
			<style>{keyStyles}</style>
			<label htmlFor={uid + "button"} className="wrap">
				<input id={uid + "button"} aria-label={label} disabled type="checkbox" />
				<button disabled type="button" className="button">
					<div className="corner" />
					<div className="inner">
						<svg
							xmlns="http://www.w3.org/2000/svg"
							fill="none"
							viewBox="0 0 390 430"
							height="100%"
							width="100%"
						>
							<g
								filter={"url(#" + uid + "inset-shadow)"}
								className="symbol"
								fill="#f7f8fc"
							>
								{bluetooth ? (
									<>
										<path
											d="M202.884 13.3026C196.814 7.84601 188.099 6.46854 180.642 9.78694C173.182 13.1055 168.377 20.4983 168.377 28.6551V164.683L78.6175 75.0327C70.5431 66.9664 57.4523 66.9664 49.3779 75.0327C41.3037 83.0988 41.3037 96.1768 49.3779 104.243L159.813 214.548L49.3787 324.853C41.3045 332.919 41.3045 345.997 49.3787 354.063C57.453 362.129 70.5439 362.129 78.6182 354.063L168.377 264.413V400.441C168.377 408.598 173.182 415.99 180.642 419.309C188.099 422.629 196.814 421.251 202.884 415.794L306.262 322.847C310.618 318.931 313.105 313.35 313.105 307.495C313.105 301.639 310.618 296.06 306.262 292.142L219.958 214.548L306.262 136.954C310.618 133.037 313.105 127.457 313.105 121.602C313.105 115.746 310.618 110.166 306.262 106.249L202.884 13.3026ZM261.524 307.495L209.728 260.926V354.063L261.524 307.495ZM261.524 121.602L209.728 168.171V75.0327L261.524 121.602Z"
											clipRule="evenodd"
											fillRule="evenodd"
										/>
										<circle r={30} cy={215} cx={343} />
										<circle r={30} cy={215} cx={46} />
									</>
								) : (
									<text
										x="195"
										y="224"
										textAnchor="middle"
										dominantBaseline="central"
										fontFamily="Helvetica Neue,Arial,sans-serif"
										fontSize={Math.min(
											320,
											675 / Math.max(1, Array.from(label).length),
										)}
										fontWeight={400}
									>
										{label}
									</text>
								)}
							</g>
							{bluetooth && (
								<g className="symbol-path">
									<circle r={10} cy={215} cx={343} />
									<circle r={10} cy={215} cx={46} />
									<path
										strokeLinejoin="round"
										strokeLinecap="round"
										d="M188.5 213.5L189.5 29L291.5 122C200.028 205.699 151.078 251.942 64 340"
									/>
									<path
										strokeLinejoin="round"
										strokeLinecap="round"
										d="M188.5 215.5L189.5 400L291.5 307C200.028 223.301 151.078 177.058 64 89"
									/>
								</g>
							)}
							<defs>
								<defs>
									<filter id={uid + "inset-shadow"}>
										<feOffset dy={0} dx={0} />
										<feGaussianBlur result="offset-blur" stdDeviation={4} />
										<feComposite
											result="inverse"
											in2="offset-blur"
											in="SourceGraphic"
											operator="out"
										/>
										<feFlood
											result="color"
											floodOpacity={0.38}
											floodColor="black"
										/>
										<feComposite
											result="shadow"
											in2="inverse"
											in="color"
											operator="in"
										/>
										<feComposite
											in2="SourceGraphic"
											in="shadow"
											operator="over"
										/>
										<feDropShadow
											floodColor="white"
											floodOpacity="0.2"
											stdDeviation={0}
											dy={2}
											dx={1}
										/>
									</filter>
								</defs>
							</defs>
						</svg>
					</div>
				</button>
				<div className="led" />
				<div className="bg">
					<div className="shine-1" />
					<div className="shine-2" />
				</div>
			</label>
			<div className="noise">
				<svg xmlns="http://www.w3.org/2000/svg" height="100%" width="100%">
					<defs>
						<pattern
							height={500}
							width={500}
							patternUnits="userSpaceOnUse"
							id={uid + "noise-pattern"}
						>
							<filter y={0} x={0} id={uid + "noise"}>
								<feTurbulence
									stitchTiles="stitch"
									numOctaves={3}
									baseFrequency="0.65"
									type="fractalNoise"
								/>
								<feBlend mode="screen" />
							</filter>
							<rect filter={"url(#" + uid + "noise)"} height={500} width={500} />
						</pattern>
					</defs>
					<rect fill={"url(#" + uid + "noise-pattern)"} height="100%" width="100%" />
				</svg>
			</div>
		</div>
	);
}
export function BluetoothKeys({ labels }: { labels: string[] }) {
	const width = Math.max(200, labels.length * 212 - 12);
	return (
		<svg
			xmlns="http://www.w3.org/2000/svg"
			role="img"
			aria-label={labels.join(" + ")}
			className="block size-full"
			width={width}
			height={200}
			viewBox={`0 0 ${width} 200`}
			preserveAspectRatio="xMidYMid meet"
		>
			{labels.map((label, i) => (
				<foreignObject
					key={label + "-" + labels.slice(0, i).filter((x) => x === label).length}
					x={i * 212}
					y="0"
					width="200"
					height="200"
				>
					<div {...{ xmlns: "http://www.w3.org/1999/xhtml" }}>
						<BluetoothKey label={label} />
					</div>
				</foreignObject>
			))}
		</svg>
	);
}
