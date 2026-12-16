import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { petsSimilarOutputSchema } from "#contracts";
import { adoptionRequests } from "../../db/schema/adoption-requests.js";
import { favourites } from "../../db/schema/favourites.js";
import * as schema from "../../db/schema/index.js";
import { petPhotos } from "../../db/schema/pet-photos.js";
import { pets } from "../../db/schema/pets.js";
import { uploads } from "../../db/schema/uploads.js";
import { startTestDb, withRollback, type TestDb } from "../../db/test/testcontainers-setup.js";
import { buildAdoptionRequest } from "../../seed/factories/request.factory.js";
import * as service from "./pets.service.js";
import type { Database, Transaction } from "../../db/types.js";

let testDb: TestDb;

async function insertUser(
  tx: Transaction,
  input: { id: string; name: string; email: string; city: string },
) {
  const { user } = await import("../../db/schema/auth.js");
  await tx.insert(user).values({
    id: input.id,
    name: input.name,
    email: input.email,
    city: input.city,
  });
}

async function insertUpload(
  tx: Transaction,
  input: { id: string; uploaderId: string; consumedAt?: Date | null },
) {
  await tx.insert(uploads).values({
    id: input.id,
    uploaderId: input.uploaderId,
    storageKey: `uploads/2026/01/${input.id}.webp`,
    mimeType: "image/webp",
    byteSize: 12_345,
    width: 800,
    height: 600,
    consumedAt: input.consumedAt ?? null,
  });
}

describe("pets.service (requires Docker)", () => {
  beforeAll(async () => {
    testDb = await startTestDb();
  }, 120_000);

  afterAll(async () => {
    await testDb.teardown();
  });

  it("R-4: pets.create always creates status='available', regardless of the caller", async () => {
    await withRollback(testDb.db, async (tx) => {
      const ownerId = uuidv7();
      await insertUser(tx, { id: ownerId, name: "Ana", email: "ana@example.com", city: "Madrid" });
      const uploadId = uuidv7();
      await insertUpload(tx, { id: uploadId, uploaderId: ownerId });

      const result = await service.create(tx as unknown as Database, ownerId, {
        name: "Rex",
        species: "dog",
        breed: null,
        sex: "male",
        ageMonths: 12,
        size: "medium",
        weightKg: null,
        description: "A very good boy who loves long walks and belly rubs every single day.",
        city: "Madrid",
        photos: [{ uploadId, alt: null }],
        isVaccinated: true,
        isNeutered: false,
        isGoodWithKids: true,
        isGoodWithPets: false,
      });

      expect(result.isOk()).toBe(true);
      if (result.isOk()) {
        expect(result.value.status).toBe("available");
        expect(result.value.photos).toHaveLength(1);
      }
    });
  });

  it("R-15: another user's uploadId is rejected on pets.create with a field error on photos[i].uploadId", async () => {
    await withRollback(testDb.db, async (tx) => {
      const ownerId = uuidv7();
      const strangerId = uuidv7();
      await insertUser(tx, { id: ownerId, name: "Ana", email: "ana2@example.com", city: "Madrid" });
      await insertUser(tx, {
        id: strangerId,
        name: "Bea",
        email: "bea@example.com",
        city: "Madrid",
      });
      const strangersUploadId = uuidv7();
      await insertUpload(tx, { id: strangersUploadId, uploaderId: strangerId });

      const result = await service.create(tx as unknown as Database, ownerId, {
        name: "Rex",
        species: "dog",
        breed: null,
        sex: "male",
        ageMonths: 12,
        size: "medium",
        weightKg: null,
        description: "A very good boy who loves long walks and belly rubs every single day.",
        city: "Madrid",
        photos: [{ uploadId: strangersUploadId, alt: null }],
        isVaccinated: false,
        isNeutered: false,
        isGoodWithKids: false,
        isGoodWithPets: false,
      });

      expect(result.isErr()).toBe(true);
      if (result.isErr()) {
        expect(result.error.code).toBe("validation_error");
        if (result.error.code === "validation_error") {
          expect(result.error.fieldErrors[0]?.field).toBe("photos[0].uploadId");
        }
      }
    });
  });

  it("R-14: reusing an already-consumed upload is rejected", async () => {
    await withRollback(testDb.db, async (tx) => {
      const ownerId = uuidv7();
      await insertUser(tx, { id: ownerId, name: "Ana", email: "ana3@example.com", city: "Madrid" });
      const uploadId = uuidv7();
      await insertUpload(tx, { id: uploadId, uploaderId: ownerId, consumedAt: new Date() });

      const result = await service.create(tx as unknown as Database, ownerId, {
        name: "Rex",
        species: "dog",
        breed: null,
        sex: "male",
        ageMonths: 12,
        size: "medium",
        weightKg: null,
        description: "A very good boy who loves long walks and belly rubs every single day.",
        city: "Madrid",
        photos: [{ uploadId, alt: null }],
        isVaccinated: false,
        isNeutered: false,
        isGoodWithKids: false,
        isGoodWithPets: false,
      });

      expect(result.isErr()).toBe(true);
      if (result.isErr()) {
        expect(result.error.code).toBe("validation_error");
      }
    });
  });

  it("R-2/R-16: pets.update by a non-owner returns not_found; sending photos replaces the whole set", async () => {
    await withRollback(testDb.db, async (tx) => {
      const ownerId = uuidv7();
      const strangerId = uuidv7();
      const petId = uuidv7();
      const photoUploadId = uuidv7();
      const newUploadId = uuidv7();
      await insertUser(tx, { id: ownerId, name: "Ana", email: "ana4@example.com", city: "Madrid" });
      await insertUser(tx, {
        id: strangerId,
        name: "Bea",
        email: "bea2@example.com",
        city: "Madrid",
      });
      await insertUpload(tx, { id: photoUploadId, uploaderId: ownerId, consumedAt: new Date() });
      await insertUpload(tx, { id: newUploadId, uploaderId: ownerId });

      const now = new Date();
      await tx.insert(pets).values({
        id: petId,
        ownerId,
        name: "Rex",
        species: "dog",
        sex: "male",
        ageMonths: 12,
        size: "medium",
        description: "A very good boy who loves long walks and belly rubs every single day.",
        city: "Madrid",
        status: "available",
        createdAt: now,
        updatedAt: now,
      });
      await tx.insert(petPhotos).values({
        id: uuidv7(),
        petId,
        uploadId: photoUploadId,
        position: 0,
        alt: null,
      });

      const strangerResult = await service.update(tx as unknown as Database, strangerId, {
        petId,
        name: "Hijacked",
      });
      expect(strangerResult.isErr()).toBe(true);
      if (strangerResult.isErr()) expect(strangerResult.error.code).toBe("not_found");

      const ownerResult = await service.update(tx as unknown as Database, ownerId, {
        petId,
        photos: [{ uploadId: newUploadId, alt: "New cover" }],
      });
      expect(ownerResult.isOk()).toBe(true);
      if (ownerResult.isOk()) {
        expect(ownerResult.value.photos).toHaveLength(1);
        expect(ownerResult.value.photos[0]?.alt).toBe("New cover");
      }

      const remainingPhotos = await tx.select().from(petPhotos).where(eq(petPhotos.petId, petId));
      expect(remainingPhotos).toHaveLength(1);
      expect(remainingPhotos[0]?.uploadId).toBe(newUploadId);
    });
  });

  it("R-5: every illegal pet status transition is rejected with conflictReason invalid_transition", async () => {
    const ILLEGAL: Array<[string, string]> = [
      ["available", "available"],
      ["adopted", "available"],
      ["adopted", "reserved"],
      ["withdrawn", "reserved"],
      ["withdrawn", "adopted"],
    ];

    for (const [from, to] of ILLEGAL) {
      await withRollback(testDb.db, async (tx) => {
        const ownerId = uuidv7();
        const petId = uuidv7();
        await insertUser(tx, {
          id: ownerId,
          name: "Ana",
          email: `ana-${petId}@example.com`,
          city: "Madrid",
        });
        const now = new Date();
        await tx.insert(pets).values({
          id: petId,
          ownerId,
          name: "Rex",
          species: "dog",
          sex: "male",
          ageMonths: 12,
          size: "medium",
          description: "A very good boy who loves long walks and belly rubs every single day.",
          city: "Madrid",
          status: from as "available" | "reserved" | "adopted" | "withdrawn",
          createdAt: now,
          updatedAt: now,
        });

        const result = await service.setStatus(tx as unknown as Database, ownerId, {
          petId,
          status: to as "available" | "reserved" | "adopted" | "withdrawn",
          declinePendingRequests: true,
        });

        expect(result.isErr()).toBe(true);
        if (result.isErr()) {
          expect(result.error.code).toBe("conflict");
          if (result.error.code === "conflict") {
            expect(result.error.reason).toBe("invalid_transition");
          }
        }
      });
    }
  });

  it("R-6: moving a pet to adopted declines exactly its pending requests, leaves accepted ones alone", async () => {
    await withRollback(testDb.db, async (tx) => {
      const guardianId = uuidv7();
      const adopterAId = uuidv7();
      const adopterBId = uuidv7();
      const petId = uuidv7();
      await insertUser(tx, {
        id: guardianId,
        name: "Ana",
        email: "guardian@example.com",
        city: "Madrid",
      });
      await insertUser(tx, {
        id: adopterAId,
        name: "Bea",
        email: "adopterA@example.com",
        city: "Madrid",
      });
      await insertUser(tx, {
        id: adopterBId,
        name: "Cid",
        email: "adopterB@example.com",
        city: "Madrid",
      });

      const now = new Date();
      await tx.insert(pets).values({
        id: petId,
        ownerId: guardianId,
        name: "Rex",
        species: "dog",
        sex: "male",
        ageMonths: 12,
        size: "medium",
        description: "A very good boy who loves long walks and belly rubs every single day.",
        city: "Madrid",
        status: "reserved",
        createdAt: now,
        updatedAt: now,
      });

      const pendingRequestId = uuidv7();
      const acceptedRequestId = uuidv7();
      await tx.insert(adoptionRequests).values([
        buildAdoptionRequest({
          id: pendingRequestId,
          petId,
          adopterId: adopterAId,
          guardianId,
          status: "pending",
          createdAt: now,
        }),
        buildAdoptionRequest({
          id: acceptedRequestId,
          petId,
          adopterId: adopterBId,
          guardianId,
          status: "accepted",
          createdAt: now,
        }),
      ]);

      const result = await service.setStatus(tx as unknown as Database, guardianId, {
        petId,
        status: "adopted",
        declinePendingRequests: true,
      });
      expect(result.isOk()).toBe(true);

      const [pendingRow] = await tx
        .select()
        .from(adoptionRequests)
        .where(eq(adoptionRequests.id, pendingRequestId));
      const [acceptedRow] = await tx
        .select()
        .from(adoptionRequests)
        .where(eq(adoptionRequests.id, acceptedRequestId));

      expect(pendingRow?.status).toBe("declined");
      expect(acceptedRow?.status).toBe("accepted");
    });
  });

  it("R-17: deleting a pet cascades to its photos, requests and favourites", async () => {
    await withRollback(testDb.db, async (tx) => {
      const guardianId = uuidv7();
      const adopterId = uuidv7();
      const petId = uuidv7();
      const uploadId = uuidv7();
      await insertUser(tx, {
        id: guardianId,
        name: "Ana",
        email: "guardian2@example.com",
        city: "Madrid",
      });
      await insertUser(tx, {
        id: adopterId,
        name: "Bea",
        email: "adopter2@example.com",
        city: "Madrid",
      });
      await insertUpload(tx, { id: uploadId, uploaderId: guardianId, consumedAt: new Date() });

      const now = new Date();
      await tx.insert(pets).values({
        id: petId,
        ownerId: guardianId,
        name: "Rex",
        species: "dog",
        sex: "male",
        ageMonths: 12,
        size: "medium",
        description: "A very good boy who loves long walks and belly rubs every single day.",
        city: "Madrid",
        status: "available",
        createdAt: now,
        updatedAt: now,
      });
      await tx.insert(petPhotos).values({
        id: uuidv7(),
        petId,
        uploadId,
        position: 0,
        alt: null,
      });
      await tx.insert(adoptionRequests).values(
        buildAdoptionRequest({
          id: uuidv7(),
          petId,
          adopterId,
          guardianId,
          status: "pending",
          createdAt: now,
        }),
      );
      await tx.insert(favourites).values({ userId: adopterId, petId, createdAt: now });

      const result = await service.remove(tx as unknown as Database, guardianId, petId);
      expect(result.isOk()).toBe(true);

      const remainingPhotos = await tx.select().from(petPhotos).where(eq(petPhotos.petId, petId));
      const remainingRequests = await tx
        .select()
        .from(adoptionRequests)
        .where(eq(adoptionRequests.petId, petId));
      const remainingFavourites = await tx
        .select()
        .from(favourites)
        .where(and(eq(favourites.petId, petId), eq(favourites.userId, adopterId)));

      expect(remainingPhotos).toHaveLength(0);
      expect(remainingRequests).toHaveLength(0);
      expect(remainingFavourites).toHaveLength(0);

      const [uploadRow] = await tx.select().from(uploads).where(eq(uploads.id, uploadId));
      expect(uploadRow).toBeDefined();
    });
  });

  it("R-2: pets.remove by a non-owner returns not_found, not forbidden", async () => {
    await withRollback(testDb.db, async (tx) => {
      const ownerId = uuidv7();
      const strangerId = uuidv7();
      const petId = uuidv7();
      await insertUser(tx, { id: ownerId, name: "Ana", email: "ana5@example.com", city: "Madrid" });
      await insertUser(tx, {
        id: strangerId,
        name: "Bea",
        email: "bea3@example.com",
        city: "Madrid",
      });
      const now = new Date();
      await tx.insert(pets).values({
        id: petId,
        ownerId,
        name: "Rex",
        species: "dog",
        sex: "male",
        ageMonths: 12,
        size: "medium",
        description: "A very good boy who loves long walks and belly rubs every single day.",
        city: "Madrid",
        status: "available",
        createdAt: now,
        updatedAt: now,
      });

      const result = await service.remove(tx as unknown as Database, strangerId, petId);
      expect(result.isErr()).toBe(true);
      if (result.isErr()) expect(result.error.code).toBe("not_found");
    });
  });

  describe("similar (US-209)", () => {
    const DESCRIPTION =
      "A very good companion who loves long walks and belly rubs every single day.";
    const T0 = new Date("2026-01-01T00:00:00.000Z").getTime();

    interface PetFixture {
      ownerId: string;
      name: string;
      species?: "dog" | "cat" | "rabbit" | "bird" | "other";
      city?: string;
      size?: "small" | "medium" | "large";
      ageMonths?: number;
      status?: "available" | "reserved" | "adopted" | "withdrawn";
      minutes?: number;
      id?: string;
    }

    async function insertPet(tx: Transaction, input: PetFixture): Promise<string> {
      const id = input.id ?? uuidv7();
      const at = new Date(T0 + (input.minutes ?? 0) * 60_000);
      await tx.insert(pets).values({
        id,
        ownerId: input.ownerId,
        name: input.name,
        species: input.species ?? "dog",
        sex: "male",
        ageMonths: input.ageMonths ?? 36,
        size: input.size ?? "medium",
        description: DESCRIPTION,
        city: input.city ?? "Madrid",
        status: input.status ?? "available",
        createdAt: at,
        updatedAt: at,
      });
      return id;
    }

    async function seedUsers(tx: Transaction, tag: string) {
      const guardianId = uuidv7();
      const otherGuardianId = uuidv7();
      const viewerId = uuidv7();
      await insertUser(tx, {
        id: guardianId,
        name: "Ana",
        email: `sim-g-${tag}@example.com`,
        city: "Madrid",
      });
      await insertUser(tx, {
        id: otherGuardianId,
        name: "Bea",
        email: `sim-o-${tag}@example.com`,
        city: "Sevilla",
      });
      await insertUser(tx, {
        id: viewerId,
        name: "Cid",
        email: `sim-v-${tag}@example.com`,
        city: "Bilbao",
      });
      return { guardianId, otherGuardianId, viewerId };
    }

    async function similarIds(
      tx: Transaction,
      petId: string,
      viewerId: string | null,
      limit = 12,
    ): Promise<string[]> {
      const result = await service.similar(tx, petId, { limit }, viewerId);
      if (result.isErr()) throw new Error(`unexpected error ${result.error.code}`);
      return result.value.items.map((p) => p.id);
    }

    it("AC1: returns at most `limit` available pets of the same species, never the source", async () => {
      await withRollback(testDb.db, async (tx) => {
        const { guardianId, otherGuardianId } = await seedUsers(tx, "ac1");
        const sourceId = await insertPet(tx, { ownerId: guardianId, name: "Source" });
        for (let i = 0; i < 6; i++) {
          await insertPet(tx, { ownerId: otherGuardianId, name: `Dog ${i}`, minutes: i + 1 });
        }
        await insertPet(tx, { ownerId: otherGuardianId, name: "Cat", species: "cat" });

        const result = await service.similar(tx, sourceId, { limit: 4 }, null);
        expect(result.isOk()).toBe(true);
        if (result.isErr()) return;
        expect(result.value.items).toHaveLength(4);
        for (const pet of result.value.items) {
          expect(pet.species).toBe("dog");
          expect(pet.status).toBe("available");
          expect(pet.id).not.toBe(sourceId);
        }
      });
    });

    it("AC2/AC4: ranks same city+size (5) > same city (3) > same size (2) > neither (0), city ignores case and spaces", async () => {
      await withRollback(testDb.db, async (tx) => {
        const { guardianId, otherGuardianId } = await seedUsers(tx, "ac2");
        const sourceId = await insertPet(tx, {
          ownerId: guardianId,
          name: "Source",
          city: "Madrid",
          size: "medium",
          ageMonths: 3,
        });
        const neither = await insertPet(tx, {
          ownerId: otherGuardianId,
          name: "Neither",
          city: "Sevilla",
          size: "large",
          ageMonths: 36,
          minutes: 4,
        });
        const sizeOnly = await insertPet(tx, {
          ownerId: otherGuardianId,
          name: "SizeOnly",
          city: "Sevilla",
          size: "medium",
          ageMonths: 36,
          minutes: 3,
        });
        const cityOnly = await insertPet(tx, {
          ownerId: otherGuardianId,
          name: "CityOnly",
          city: "MADRID",
          size: "large",
          ageMonths: 36,
          minutes: 2,
        });
        const cityAndSize = await insertPet(tx, {
          ownerId: otherGuardianId,
          name: "CityAndSize",
          city: " madrid ",
          size: "medium",
          ageMonths: 36,
          minutes: 1,
        });

        expect(await similarIds(tx, sourceId, null)).toEqual([
          cityAndSize,
          cityOnly,
          sizeOnly,
          neither,
        ]);
      });
    });

    it("scores +1 for a candidate in the source's age group", async () => {
      await withRollback(testDb.db, async (tx) => {
        const { guardianId, otherGuardianId } = await seedUsers(tx, "age");
        const sourceId = await insertPet(tx, {
          ownerId: guardianId,
          name: "Source",
          city: "Madrid",
          size: "medium",
          ageMonths: 24,
        });
        const otherGroup = await insertPet(tx, {
          ownerId: otherGuardianId,
          name: "Young",
          city: "Sevilla",
          size: "large",
          ageMonths: 23,
          minutes: 2,
        });
        const sameGroup = await insertPet(tx, {
          ownerId: otherGuardianId,
          name: "Adult",
          city: "Sevilla",
          size: "large",
          ageMonths: 95,
          minutes: 1,
        });

        expect(await similarIds(tx, sourceId, null)).toEqual([sameGroup, otherGroup]);
      });
    });

    it("AC3: ties break by createdAt desc, then id desc, and the order is stable", async () => {
      await withRollback(testDb.db, async (tx) => {
        const { guardianId, otherGuardianId } = await seedUsers(tx, "ac3");
        const sourceId = await insertPet(tx, { ownerId: guardianId, name: "Source" });
        const older = await insertPet(tx, { ownerId: otherGuardianId, name: "Older", minutes: 1 });
        const newer = await insertPet(tx, { ownerId: otherGuardianId, name: "Newer", minutes: 5 });
        const sortedIds = [uuidv7(), uuidv7()].sort();
        const lowId = sortedIds[0] as string;
        const highId = sortedIds[1] as string;
        await insertPet(tx, { ownerId: otherGuardianId, name: "TieLow", minutes: 3, id: lowId });
        await insertPet(tx, { ownerId: otherGuardianId, name: "TieHigh", minutes: 3, id: highId });

        const first = await similarIds(tx, sourceId, null);
        expect(first).toEqual([newer, highId, lowId, older]);
        expect(await similarIds(tx, sourceId, null)).toEqual(first);
      });
    });

    it("AC5: excludes the signed-in viewer's own pets; anonymous callers can see them", async () => {
      await withRollback(testDb.db, async (tx) => {
        const { guardianId, otherGuardianId, viewerId } = await seedUsers(tx, "ac5");
        const sourceId = await insertPet(tx, { ownerId: guardianId, name: "Source" });
        const viewersPet = await insertPet(tx, { ownerId: viewerId, name: "Mine", minutes: 2 });
        const othersPet = await insertPet(tx, {
          ownerId: otherGuardianId,
          name: "Theirs",
          minutes: 1,
        });

        expect(await similarIds(tx, sourceId, viewerId)).toEqual([othersPet]);
        expect(await similarIds(tx, sourceId, null)).toEqual([viewersPet, othersPet]);
      });
    });

    it("AC6: never returns reserved, adopted or withdrawn candidates", async () => {
      await withRollback(testDb.db, async (tx) => {
        const { guardianId, otherGuardianId } = await seedUsers(tx, "ac6");
        const sourceId = await insertPet(tx, { ownerId: guardianId, name: "Source" });
        const available = await insertPet(tx, { ownerId: otherGuardianId, name: "Available" });
        for (const status of ["reserved", "adopted", "withdrawn"] as const) {
          await insertPet(tx, { ownerId: otherGuardianId, name: status, status });
        }

        expect(await similarIds(tx, sourceId, null)).toEqual([available]);
      });
    });

    it("AC7: items match petSchema with ordered photos and the viewer's own flags", async () => {
      await withRollback(testDb.db, async (tx) => {
        const { guardianId, otherGuardianId, viewerId } = await seedUsers(tx, "ac7");
        const sourceId = await insertPet(tx, { ownerId: guardianId, name: "Source" });
        const candidateId = await insertPet(tx, { ownerId: otherGuardianId, name: "Candidate" });

        const coverUpload = uuidv7();
        const secondUpload = uuidv7();
        await insertUpload(tx, {
          id: coverUpload,
          uploaderId: otherGuardianId,
          consumedAt: new Date(),
        });
        await insertUpload(tx, {
          id: secondUpload,
          uploaderId: otherGuardianId,
          consumedAt: new Date(),
        });
        await tx.insert(petPhotos).values([
          { id: uuidv7(), petId: candidateId, uploadId: secondUpload, position: 1, alt: "second" },
          { id: uuidv7(), petId: candidateId, uploadId: coverUpload, position: 0, alt: "cover" },
        ]);

        const now = new Date();
        await tx
          .insert(favourites)
          .values({ userId: viewerId, petId: candidateId, createdAt: now });
        await tx.insert(adoptionRequests).values(
          buildAdoptionRequest({
            id: uuidv7(),
            petId: candidateId,
            adopterId: viewerId,
            guardianId: otherGuardianId,
            status: "pending",
            createdAt: now,
          }),
        );

        const asViewer = await service.similar(tx, sourceId, { limit: 4 }, viewerId);
        expect(asViewer.isOk()).toBe(true);
        if (asViewer.isErr()) return;
        const output = petsSimilarOutputSchema.parse(asViewer.value);
        const [item] = output.items;
        expect(item?.id).toBe(candidateId);
        expect(item?.photos.map((p) => p.alt)).toEqual(["cover", "second"]);
        expect(item?.photos[0]?.url).toBe(`/api/v1/uploads/${coverUpload}/raw`);
        expect(item?.isFavourited).toBe(true);
        expect(item?.viewerRequestStatus).toBe("pending");

        const anonymous = await service.similar(tx, sourceId, { limit: 4 }, null);
        if (anonymous.isErr()) throw new Error("unexpected error");
        expect(anonymous.value.items[0]?.isFavourited).toBe(false);
        expect(anonymous.value.items[0]?.viewerRequestStatus).toBeNull();
      });
    });

    it("AC9: unknown pet is not_found; a withdrawn pet is not_found except for its owner", async () => {
      await withRollback(testDb.db, async (tx) => {
        const { guardianId, otherGuardianId, viewerId } = await seedUsers(tx, "ac9");
        const withdrawnId = await insertPet(tx, {
          ownerId: guardianId,
          name: "Withdrawn",
          status: "withdrawn",
        });
        await insertPet(tx, { ownerId: otherGuardianId, name: "Candidate" });

        const unknown = await service.similar(tx, uuidv7(), { limit: 4 }, null);
        expect(unknown.isErr() && unknown.error.code).toBe("not_found");

        const anonymous = await service.similar(tx, withdrawnId, { limit: 4 }, null);
        expect(anonymous.isErr() && anonymous.error.code).toBe("not_found");

        const stranger = await service.similar(tx, withdrawnId, { limit: 4 }, viewerId);
        expect(stranger.isErr() && stranger.error.code).toBe("not_found");

        const owner = await service.similar(tx, withdrawnId, { limit: 4 }, guardianId);
        expect(owner.isOk()).toBe(true);
        if (owner.isOk()) expect(owner.value.items).toHaveLength(1);
      });
    });

    it("AC10: no candidates gives an empty list", async () => {
      await withRollback(testDb.db, async (tx) => {
        const { guardianId, otherGuardianId } = await seedUsers(tx, "ac10");
        const sourceId = await insertPet(tx, { ownerId: guardianId, name: "Source" });
        await insertPet(tx, { ownerId: otherGuardianId, name: "Cat", species: "cat" });

        const result = await service.similar(tx, sourceId, { limit: 4 }, null);
        expect(result.isOk()).toBe(true);
        if (result.isOk()) expect(result.value).toEqual({ items: [] });
      });
    });

    it("AC11: runs three statements (source, candidates, photos)", async () => {
      let statements = 0;
      const countingDb = drizzle(testDb.pool, {
        schema,
        logger: { logQuery: () => void statements++ },
      });
      await withRollback(countingDb, async (tx) => {
        const { guardianId, otherGuardianId } = await seedUsers(tx, "ac11");
        const sourceId = await insertPet(tx, { ownerId: guardianId, name: "Source" });
        await insertPet(tx, { ownerId: otherGuardianId, name: "A", minutes: 1 });
        await insertPet(tx, { ownerId: otherGuardianId, name: "B", minutes: 2 });

        statements = 0;
        const result = await service.similar(tx, sourceId, { limit: 4 }, null);
        expect(result.isOk()).toBe(true);
        expect(statements).toBe(3);
      });
    });
  });
});
