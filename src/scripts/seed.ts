import { loadEnvFile } from "node:process";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { prisma } from "../app/lib/prisma.js";
import { env } from "../app/config/env.js";
import { hashPassword } from "../app/utils/password.js";

loadEnvFile(".env.seed");

const locations = [
  ["Dhanmondi", 23.7461, 90.3742],
  ["Gulshan", 23.7925, 90.4078],
  ["Banani", 23.7937, 90.4066],
  ["Mirpur", 23.8041, 90.3667],
  ["Uttara", 23.8759, 90.3795],
  ["Mohakhali", 23.7806, 90.4006],
  ["Bashundhara", 23.8223, 90.4255],
  ["Motijheel", 23.7331, 90.4175],
] as const;

const ambulanceTypes = [
  "BASIC",
  "BASIC",
  "BASIC",
  "BASIC",
  "ADVANCED",
  "ADVANCED",
  "ICU",
  "ICU",
] as const;

function getPassword(key: string): string {
  const password = process.env[key];

  if (!password || password.length < 16) {
    throw new Error("Missing or invalid seed credential: " + key);
  }

  return password;
}

async function confirmDevelopmentDatabase(): Promise<void> {
  if (env.NODE_ENV !== "development" || process.env.VERCEL) {
    throw new Error("Seeding is restricted to local development.");
  }

  const databaseUrl = process.env.DATABASE_URL;
  const directUrl = process.env.DIRECT_URL;

  if (!databaseUrl || !directUrl) {
    throw new Error("Database configuration missing.");
  }

  const pooled = new URL(databaseUrl);
  const direct = new URL(directUrl);

  if (
    !pooled.hostname.endsWith(".neon.tech") ||
    !direct.hostname.endsWith(".neon.tech") ||
    !pooled.hostname.includes("-pooler.") ||
    pooled.hostname.replace("-pooler.", ".") !== direct.hostname ||
    pooled.pathname !== direct.pathname
  ) {
    throw new Error("Database endpoint mismatch.");
  }

  const terminal = createInterface({ input: stdin, output: stdout });

  try {
    const confirmation = await terminal.question(
      "Enter the development branch direct hostname from Neon: ",
    );

    if (confirmation.trim() !== direct.hostname) {
      throw new Error("Development hostname confirmation failed.");
    }
  } finally {
    terminal.close();
  }
}

async function main(): Promise<void> {
  await confirmDevelopmentDatabase();

  console.log("Preparing secure development credentials...");

  const accounts: {
    name: string;
    email: string;
    passwordHash: string;
    role: "ADMIN" | "PATIENT" | "DRIVER";
  }[] = [];

  accounts.push({
    name: "MedRelay Demo Administrator",
    email: "admin@medrelay.test",
    passwordHash: await hashPassword(getPassword("SEED_ADMIN_PASSWORD")),
    role: "ADMIN",
  });

  for (let i = 1; i <= 5; i++) {
    accounts.push({
      name: "Demo Patient " + i,
      email: "patient" + i + "@medrelay.test",
      passwordHash: await hashPassword(getPassword("SEED_PATIENT_" + i + "_PASSWORD")),
      role: "PATIENT",
    });
  }

  for (let i = 1; i <= 8; i++) {
    accounts.push({
      name: "Demo Driver " + i,
      email: "driver" + i + "@medrelay.test",
      passwordHash: await hashPassword(getPassword("SEED_DRIVER_" + i + "_PASSWORD")),
      role: "DRIVER",
    });
  }

  console.log("Password hashing completed.");

  await prisma.$transaction(
    async (tx) => {
      await tx.user.createMany({
        data: accounts.map((account) => ({
          ...account,
          isEmailVerified: true,
          status: "ACTIVE",
        })),
        skipDuplicates: true,
      });

      const users = await tx.user.findMany({
        where: {
          email: { in: accounts.map((account) => account.email) },
        },
        select: {
          id: true,
          email: true,
          role: true,
          status: true,
          deletedAt: true,
        },
      });

      for (const account of accounts) {
        const existing = users.find((user) => user.email === account.email);

        if (
          !existing ||
          existing.role !== account.role ||
          existing.status !== "ACTIVE" ||
          existing.deletedAt !== null
        ) {
          throw new Error("Existing seed account conflict.");
        }
      }

      await tx.ambulance.createMany({
        data: ambulanceTypes.map((type, index) => ({
          registration: "MR-DEMO-" + String(index + 1).padStart(3, "0"),
          type,
          status: index === 7 ? "MAINTENANCE" : "AVAILABLE",
        })),
        skipDuplicates: true,
      });

      const ambulances = await tx.ambulance.findMany({
        where: {
          registration: {
            in: ambulanceTypes.map((_, index) => "MR-DEMO-" + String(index + 1).padStart(3, "0")),
          },
          deletedAt: null,
        },
        select: {
          id: true,
          registration: true,
          type: true,
        },
      });

      const profiles = locations.map((location, index) => {
        const number = index + 1;

        const driver = users.find((user) => user.email === "driver" + number + "@medrelay.test");

        const ambulance = ambulances.find(
          (vehicle) => vehicle.registration === "MR-DEMO-" + String(number).padStart(3, "0"),
        );

        if (!driver || !ambulance || ambulance.type !== ambulanceTypes[index]) {
          throw new Error("Driver or ambulance seed conflict.");
        }

        return {
          userId: driver.id,
          ambulanceId: ambulance.id,
          licenseNumber: "DEMO-LIC-" + String(number).padStart(3, "0"),
          latitude: location[1],
          longitude: location[2],
          locatedAt: new Date(),
          status: index >= 6 ? ("OFFLINE" as const) : ("AVAILABLE" as const),
        };
      });

      await tx.driverProfile.createMany({
        data: profiles,
        skipDuplicates: true,
      });

      const savedProfiles = await tx.driverProfile.findMany({
        where: {
          userId: { in: profiles.map((profile) => profile.userId) },
        },
      });

      for (const profile of profiles) {
        const saved = savedProfiles.find((item) => item.userId === profile.userId);

        if (
          !saved ||
          saved.ambulanceId !== profile.ambulanceId ||
          saved.licenseNumber !== profile.licenseNumber
        ) {
          throw new Error("Driver pairing conflict.");
        }
      }

      await tx.hospital.createMany({
        data: locations.slice(0, 6).map((location, index) => ({
          id: "10000000-0000-4000-8000-" + String(index + 1).padStart(12, "0"),
          name: "MedRelay Demo Hospital " + (index + 1),
          address: location[0] + ", Dhaka, Bangladesh",
          latitude: location[1],
          longitude: location[2],
          isActive: true,
        })),
        skipDuplicates: true,
      });
    },
    {
      maxWait: 15000,
      timeout: 60000,
    },
  );

  const [users, drivers, ambulances, hospitals] = await Promise.all([
    prisma.user.count(),
    prisma.driverProfile.count(),
    prisma.ambulance.count(),
    prisma.hospital.count(),
  ]);

  console.log("========================================");
  console.log("MEDRELAY DATABASE SEED REPORT");
  console.log("========================================");
  console.log("Users:", users);
  console.log("Driver profiles:", drivers);
  console.log("Ambulances:", ambulances);
  console.log("Hospitals:", hospitals);
  console.log("SEED COMPLETED SUCCESSFULLY");
}

main()
  .catch((error: unknown) => {
    if (error instanceof Error) {
      console.error("Seed failed:", error.name);
      if ("code" in error) {
        console.error("Error code:", error.code);
      } else {
        console.error(error.message);
      }
    }

    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
