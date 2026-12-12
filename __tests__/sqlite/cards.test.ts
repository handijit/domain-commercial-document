import { describe, expect, test } from "vitest";

import { MISSING, setup, refusal } from "../support/world";

const code = refusal;

// The vehicle and driver cards of a dispatch (bookkeeping §3.3, K10: e-İrsaliye in two engines).

describe("vehicle cards", () => {
  test("a plate is written one way and is unique among live cards, however it is spaced", () => {
    const { service } = setup();
    const truck = service.vehicles.create({ plate: " 34abc123 " });
    expect(truck).toMatchObject({ plate: "34 ABC 123", version: 1 });
    expect(() => service.vehicles.create({ plate: "34 ABC  123" })).toThrow(
      code("VEHICLE_PLATE_TAKEN")
    );
    expect(() => service.vehicles.create({ plate: "34 Ç 12" })).toThrow(
      expect.objectContaining({
        details: expect.objectContaining({ reason: "INVALID_INPUT" }),
        fields: [
          { field: "plate", message: "Plakayı 34 ABC 123 biçiminde girin." },
        ],
      })
    );
    expect(service.vehicles.findByPlate("34ABC123")?.id).toBe(truck.id);
    expect(service.vehicles.findByPlate("06 A 1234")).toBeNull();
    expect(service.vehicles.findByPlate("bir plaka değil")).toBeNull();
    expect(service.vehicles.get(truck.id)).toEqual(truck);
    expect(service.vehicles.get(MISSING)).toBeNull();
  });

  test("changed under the optimistic lock; its own plate again, not another's", () => {
    const { service } = setup();
    const truck = service.vehicles.create({ plate: "34 ABC 123" });
    const van = service.vehicles.create({ plate: "06 A 1234" });
    const same = service.vehicles.update(truck.id, truck.version, {
      plate: "34abc123",
    });
    // The same plate written another way changes nothing: @handijitcom/data writes no empty change.
    expect(same.version).toBe(1);
    expect(() =>
      service.vehicles.update(van.id, van.version, { plate: "34 ABC 123" })
    ).toThrow(code("VEHICLE_PLATE_TAKEN"));
    expect(() =>
      service.vehicles.update(van.id, van.version + 1, { plate: "35 B 1000" })
    ).toThrow(code("VERSION_CONFLICT"));
    expect(service.vehicles.update(van.id, van.version, {}).plate).toBe(
      "06 A 1234"
    );
    expect(() =>
      service.vehicles.update(MISSING, 1, { plate: "35 B 1000" })
    ).toThrow(code("VEHICLE_NOT_FOUND"));
  });

  test("soft-deleted and brought back while its plate is still free", () => {
    const { service } = setup();
    const truck = service.vehicles.create({ plate: "34 ABC 123" });
    service.vehicles.remove(truck.id, truck.version);
    expect(service.vehicles.get(truck.id)).toBeNull();
    expect(() => service.vehicles.remove(truck.id, 2)).toThrow(
      code("VEHICLE_NOT_FOUND")
    );
    const again = service.vehicles.create({ plate: "34 ABC 123" });
    expect(() => service.vehicles.restore(truck.id, 2)).toThrow(
      code("VEHICLE_PLATE_TAKEN")
    );
    service.vehicles.remove(again.id, again.version);
    expect(service.vehicles.restore(truck.id, 2)).toMatchObject({
      plate: "34 ABC 123",
      version: 3,
    });
    expect(() => service.vehicles.restore(MISSING, 1)).toThrow(
      code("VEHICLE_NOT_FOUND")
    );
  });

  test("listed by plate, searched and paged", () => {
    const { service } = setup();
    for (const plate of ["35 B 1000", "06 A 1234", "34 ABC 123"])
      service.vehicles.create({ plate });
    expect(service.vehicles.list().rows.map((each) => each.plate)).toEqual([
      "06 A 1234",
      "34 ABC 123",
      "35 B 1000",
    ]);
    expect(service.vehicles.list({ search: "abc" })).toMatchObject({
      total: 1,
      rows: [{ plate: "34 ABC 123" }],
    });
    expect(service.vehicles.list({ offset: 1, limit: 1 })).toMatchObject({
      total: 3,
      rows: [{ plate: "34 ABC 123" }],
    });
  });
});

describe("driver cards", () => {
  test("a name and a valid TCKN, unique among live cards", () => {
    const { service } = setup();
    const driver = service.drivers.create({
      name: "  Mehmet   Şoför ",
      tckn: "10000000146",
    });
    expect(driver).toMatchObject({ name: "Mehmet Şoför", tckn: "10000000146" });
    expect(() =>
      service.drivers.create({ name: "Ali", tckn: "10000000146" })
    ).toThrow(code("DRIVER_TCKN_TAKEN"));
    for (const [input, field, message] of [
      [{ name: " ", tckn: "12345678950" }, "name", "Bu alanı doldurun."],
      [
        { name: "x".repeat(121), tckn: "12345678950" },
        "name",
        "Bu alan çok uzun.",
      ],
      [
        { name: "Ali", tckn: "12345678901" },
        "tckn",
        "T.C. kimlik numarası 11 haneli ve geçerli olmalı.",
      ],
    ] as const)
      expect(() => service.drivers.create(input)).toThrow(
        expect.objectContaining({ fields: [{ field, message }] })
      );
    expect(service.drivers.findByTckn(" 10000000146 ")?.id).toBe(driver.id);
    expect(service.drivers.findByTckn("12345678950")).toBeNull();
    const renamed = service.drivers.update(driver.id, driver.version, {
      name: "Mehmet Yılmaz",
    });
    expect(renamed).toMatchObject({ name: "Mehmet Yılmaz", version: 2 });
    expect(service.drivers.list({ search: "yilmaz" }).total).toBe(1);
    expect(() => service.drivers.get(MISSING)).not.toThrow();
    expect(() => service.drivers.update(MISSING, 1, {})).toThrow(
      code("DRIVER_NOT_FOUND")
    );
  });
});
