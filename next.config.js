/** @type {import('next').NextConfig} */
const nextConfig = {
  experimental: {
    serverComponentsExternalPackages: ['openai', 'playwright', 'playwright-core'],
  },
};

module.exports = nextConfig;
