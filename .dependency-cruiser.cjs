/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "no-circular",
      severity: "error",
      comment: "Prevent circular dependencies across console worker and frontend modules.",
      from: {},
      to: {
        circular: true,
      },
    },
    {
      name: "application-no-worker-entrypoint",
      severity: "error",
      comment: "Application modules must not import top-level worker.js entrypoint.",
      from: {
        path: "^web/strategy-switch-console/application/",
      },
      to: {
        path: "^web/strategy-switch-console/worker\\.js$",
      },
    },
    {
      name: "frontend-no-worker-server",
      severity: "error",
      comment: "Browser frontend modules must not import Cloudflare Worker application modules.",
      from: {
        path: "^web/strategy-switch-console/frontend/src/",
      },
      to: {
        path: "^web/strategy-switch-console/(?:worker\\.js|application/)",
      },
    },
  ],
  options: {
    doNotFollow: {
      path: "node_modules",
    },
    exclude: {
      path: "(?:node_modules|/dist/|v2_asset_map\\.js$|\\.d\\.ts$)",
    },
    tsConfig: {
      fileName: "web/strategy-switch-console/frontend/tsconfig.json",
    },
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "require", "node", "default"],
    },
  },
};
