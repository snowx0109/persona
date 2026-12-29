// What App.tsx's lazyPage loads. The page itself is one import further, so its long list of chunks is named here and not
// in the first screen's code; it starts as soon as this file is in, a hover's preload included.
import { lazyPage } from "../../lib/lazy-page";

const ProjectsWorkspace = lazyPage(() => import("./ProjectsWorkspace").then((m) => m.ProjectsWorkspace));
ProjectsWorkspace.preload().catch(() => {}); // a failure shows, with a retry, where the page draws

export default ProjectsWorkspace;
