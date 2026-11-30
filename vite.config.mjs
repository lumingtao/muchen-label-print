import { defineConfig } from 'vite'

export default defineConfig({
  base: './',
  build: {
    license: true,
    rolldownOptions: {
      onwarn(warning, forward) {
        if (warning.code !== 'MODULE_LEVEL_DIRECTIVE' || !warning.id?.includes('/node_modules/')) forward(warning)
      },
    },
  },
})
