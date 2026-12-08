/**
 * This fork runs Recordly as an account-free local build by default.
 *
 * Set `VITE_RECORDLY_LOCAL_MODE=false` at build time to restore the upstream
 * account, billing and cloud-share surfaces. Keeping upstream code in place and
 * disabling it here keeps merges from `origin/main` small.
 *
 * The flag is off under the test runner so the upstream test suite keeps
 * validating the upstream account flows.
 */
export const LOCAL_MODE =
	import.meta.env.VITE_RECORDLY_LOCAL_MODE !== "false" && import.meta.env.MODE !== "test";
