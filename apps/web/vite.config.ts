import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

function fogBuildPlugin(apiUrl: string | undefined, isBuild: boolean): Plugin {
  return {
    name: 'fog-build-checks',
    configResolved() {
      if (isBuild && !apiUrl) {
        throw new Error(
          'VITE_API_URL is required for production builds. Run `npm run sync:api-url` or pass VITE_API_URL.',
        );
      }
    },
    transformIndexHtml(html) {
      if (!apiUrl) return html;
      let origin = '';
      try {
        origin = new URL(apiUrl).origin;
      } catch {
        return html;
      }
      return {
        html,
        tags: [
          {
            tag: 'link',
            attrs: { rel: 'preconnect', href: origin, crossorigin: '' },
            injectTo: 'head',
          },
        ],
      };
    },
  };
}

// export default defineConfig(({ command, mode }) => {
//   const env = loadEnv(mode, __dirname, '');
//   const apiUrl = process.env.VITE_API_URL || env.VITE_API_URL;
//   return {
//     plugins: [react(), fogBuildPlugin(apiUrl, command === 'build')],
//     resolve: {
//       alias: {
//         '@': resolve(__dirname, 'src'),
//       },
//     },
//     build: {
//       target: 'es2022',
//       rollupOptions: {
//         output: {
//           manualChunks: {
//             react: ['react', 'react-dom', 'react-router-dom'],
//             query: ['@tanstack/react-query'],
//           },
//         },
//       },
//     },
//   };
// });

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, __dirname, '');
  const apiUrl = process.env.VITE_API_URL || env.VITE_API_URL;
  return {
    plugins: [react(), fogBuildPlugin(apiUrl, command === 'build')],
    server: {
      allowedHosts: true,
      proxy: {
        '/api': {
          target: 'http://127.0.0.1:3000',
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/api/, ''), // Remove this line if your backend routes already start with /api
        },
      },
    },
    resolve: {
      alias: {
        '@': resolve(__dirname, 'src'),
      },
    },
    build: {
      target: 'es2022',
      rollupOptions: {
        output: {
          manualChunks: {
            react: ['react', 'react-dom', 'react-router-dom'],
            query: ['@tanstack/react-query'],
          },
        },
      },
    },
  };
});

