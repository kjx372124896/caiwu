// API exposed to the renderer as window.workbench. Every method returns a Promise
// and every payload/result is a plain structured-clone friendly object.
// Type-only imports keep Node-only core modules out of the renderer bundle.
export interface WorkbenchApi {
  settings: {
    getProfileRoot(): Promise<string>
    setProfileRoot(p: string): Promise<void>
  }
}
