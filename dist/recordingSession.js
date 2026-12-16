import { statSync } from "node:fs";
// One stdio connection per process. Never search the user's recording directory.
export class RecordingSession {
    latest;
    remember(result) {
        if (result.success && result.filePath)
            this.latest = result.filePath;
    }
    resolve(path) {
        if (path !== undefined)
            return path;
        if (!this.latest)
            return undefined;
        try {
            if (statSync(this.latest).isFile())
                return this.latest;
        }
        catch {
            // A cleanup or permission change can invalidate a previous recording.
        }
        this.latest = undefined;
        return undefined;
    }
}
//# sourceMappingURL=recordingSession.js.map