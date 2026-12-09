export const STABLE_UPDATE_CHANNEL = "latest";
export const EXPERIMENTAL_UPDATE_CHANNEL = "beta";
export const OFFICIAL_UPDATE_CHANNEL = "official";
export const EXPERIMENTAL_UPDATE_DESCRIPTION =
	"You've opted into experimental updates so you have the choice to test the latest update of Recordly before it's widely available.";

export interface UpdateChannelConfiguration {
	channel:
		| typeof STABLE_UPDATE_CHANNEL
		| typeof EXPERIMENTAL_UPDATE_CHANNEL
		| typeof OFFICIAL_UPDATE_CHANNEL;
	allowPrerelease: boolean;
	allowDowngrade: false;
}

export function getUpdateChannelConfiguration(
	experimentalUpdatesEnabled: boolean,
	official = false,
): UpdateChannelConfiguration {
	return {
		channel: official
			? OFFICIAL_UPDATE_CHANNEL
			: experimentalUpdatesEnabled
				? EXPERIMENTAL_UPDATE_CHANNEL
				: STABLE_UPDATE_CHANNEL,
		allowPrerelease: !official && experimentalUpdatesEnabled,
		allowDowngrade: false,
	};
}
