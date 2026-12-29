/** @type {import('next').NextConfig} */
const nextConfig = {
  // Next 14's bundled CSS HMR helper removes detached links on both load and
  // error. Use the guarded upstream runtime for the dev client only. Leave the
  // extraction plugin, server build and production chunks untouched.
  webpack(config, { dev, isServer, webpack }) {
    if (dev && !isServer) {
      config.plugins.push(new webpack.NormalModuleReplacementPlugin(
        /[\\/]next[\\/]dist[\\/]compiled[\\/]mini-css-extract-plugin[\\/]hmr[\\/]hotModuleReplacement\.js$/,
        require.resolve('mini-css-extract-plugin/dist/hmr/hotModuleReplacement.js'),
      ));
    }
    return config;
  },
  experimental: {
    instrumentationHook: true,
    serverComponentsExternalPackages: ['openai', 'playwright', 'playwright-core'],
  },
};

module.exports = nextConfig;
