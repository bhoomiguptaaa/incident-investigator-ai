import { startServiceServer } from "../fault-server";

startServiceServer({
  serviceName: "payment-service",
  baseLatencyMs: 20,
  routes: {
    "/pay": () => ({
      status: 200,
      body: { ok: true, service: "payment-service", db: "postgres" },
    }),
  },
});
