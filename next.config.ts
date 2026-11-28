import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  poweredByHeader: false,
  experimental: { serverActions: { allowedOrigins: [] } },
};

export default nextConfig;
