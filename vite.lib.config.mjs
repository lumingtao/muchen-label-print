import { defineConfig } from 'vite'

const dependencies = /^(react|react-dom|antd|fflate|jsbarcode|lpapi-ble)(\/|$)/

export default defineConfig({
  build: {
    outDir: 'lib',
    emptyOutDir: false,
    lib: { entry: 'src/library.mjs', formats: ['es'], fileName: () => 'label-print.js', cssFileName: 'label-print' },
    rolldownOptions: { external: id => dependencies.test(id) },
  },
})
