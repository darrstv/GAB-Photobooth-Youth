import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  // Relative asset base so the built app works from any deploy path / file://.
  base: './',
  plugins: [react()],
});
