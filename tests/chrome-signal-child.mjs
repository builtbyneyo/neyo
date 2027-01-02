import { launchChrome } from "./chrome-helper.mjs";

const chromePath = process.argv[2];
const launched = await launchChrome(chromePath, "neyo-signal-");
process.stdout.write(JSON.stringify({ pid: launched.chrome.pid, profile: launched.profile }) + "\n");
setInterval(() => {}, 1000);
