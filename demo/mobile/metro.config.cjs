const { getDefaultConfig } = require("expo/metro-config");
const path = require("node:path"),
  root = __dirname;
const config = getDefaultConfig(root);
config.watchFolders = [path.resolve(process.env.EM_MOBILE_NODE_MODULES)];
config.resolver.nodeModulesPaths = [
  path.resolve(process.env.EM_MOBILE_NODE_MODULES),
];
config.resolver.resolveRequest = (ctx, name, platform) => {
  if (process.env.EM_PORTRAIT_DEMO === "1" && name === "expo-secure-store")
    return { type: "sourceFile", filePath: path.join(root, "voice-store.js") };
  if (process.env.EM_VOICE_DEMO === "1" && name === "expo-secure-store" &&
      ctx.originModulePath.endsWith("voice-settings.ts"))
    return { type: "sourceFile", filePath: path.join(root, "voice-store.js") };
  const local = path.resolve(path.dirname(ctx.originModulePath), name);
  if (
    local === path.resolve(root, "src/mibo/link") ||
    local === path.resolve(root, "src/connection/remote-client")
  )
    return { type: "sourceFile", filePath: path.join(root, "fixture.js") };
  if (
    name === "expo-camera" &&
    ctx.originModulePath.endsWith("ScannerScreen.tsx")
  )
    return { type: "sourceFile", filePath: path.join(root, "sensor.js") };
  return ctx.resolveRequest(ctx, name, platform);
};
module.exports = config;
