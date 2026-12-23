import { defineConfig } from 'vite';

export default defineConfig({
  // Relative URLs, so the build works from any path, including username.github.io/<repo>/.
  base: './',
  worker: { format: 'es' },
});
