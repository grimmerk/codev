/**
 * The environment for a program that the command line starts. The app's own
 * binary runs these files as plain Node only because ELECTRON_RUN_AS_NODE
 * says so. Handed on, it turns every Electron app below into plain Node too:
 * in a new session `yarn start` of an Electron project, or a browser test,
 * would open nothing. Standalone (plain Node) the variable is the caller's own.
 */
export const childEnv = (
  env: Record<string, string | undefined> = process.env,
): NodeJS.ProcessEnv => {
  const rest = { ...env };
  if (process.versions.electron) delete rest.ELECTRON_RUN_AS_NODE;
  return rest;
};
