export const name = 'gate-host-services'
// workingDirectory and sandboxPolicy are in the base profile; the other three
// require the opt-in real web host providers exercised by --host-services web.
export const inject = ['webServer', 'connection', 'workspaceFiles', 'workingDirectory', 'sandboxPolicy']
export function apply() {}
