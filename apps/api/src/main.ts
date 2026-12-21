import "reflect-metadata";
import { HajjPackagesController } from "./core/hajj-packages";
import { OperationsController } from "./core/operations";
import { CatalogController } from "./core/catalog";
import { InitialAdminController } from "./core/initial-admin";
import { CompanyUsersController } from "./core/company-users";
import { SubscriptionBillingController } from "./core/subscription-billing";
import { CompanyLicenseController } from "./core/company-license";
import { CompanyController, CompanyRegistry } from "./core/company-registry";
import { AuthController, IdentityService } from "./core/identity";
import { loadAppConfig } from "./core/config";
import {
  Controller,
  Get,
  Module,
  ServiceUnavailableException,
} from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { Pool } from "pg";
import type { ProcessHealth } from "@nexsuite/contracts";
const pool = new Pool({
  host: "127.0.0.1",
  port: Number(process.env.PGPORT ?? 5432),
  user: "nex_probe",
  database: "nexsuite",
  password: process.env.PROBE_PASSWORD,
  max: 2,
  connectionTimeoutMillis: 1200,
  query_timeout: 1200,
});
pool.on("error", () => console.error("Database probe connection lost"));
@Controller("api/v1")
class HealthController {
  @Get("health") health(): ProcessHealth {
    return { service: "api", status: "up" };
  }
  @Get("ready") async ready() {
    try {
      await pool.query("SELECT 1");
      return { status: "ready" };
    } catch {
      throw new ServiceUnavailableException();
    }
  }
}
@Module({
  controllers: [
    HealthController,
    AuthController,
    CompanyController,
    CatalogController,
    OperationsController,
    HajjPackagesController,
    InitialAdminController,
    CompanyUsersController,
    SubscriptionBillingController,
    CompanyLicenseController,
  ],
  providers: [IdentityService, CompanyRegistry],
})
class AppModule {}
async function start() {
  loadAppConfig();
  const app = await NestFactory.create(AppModule);
  await app.listen(Number(process.env.API_PORT ?? 4000), "127.0.0.1");
}
void start();
