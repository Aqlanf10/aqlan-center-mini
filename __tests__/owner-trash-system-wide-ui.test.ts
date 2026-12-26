import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { OWNER_TRASH_ELIGIBLE_KINDS } from "../lib/owner-trash-policy";

function read(relPath: string): string {
  return readFileSync(join(process.cwd(), relPath), "utf8");
}

describe("System-wide OwnerTrashModal & OwnerRecordActionMenu wiring", () => {
  const wiredScreens: Array<{
    file: string;
    expectedComponents: string[];
    expectedEntityKinds: string[];
  }> = [
    {
      file: "app/settings/page.tsx",
      expectedComponents: ["OwnerTrashModal"],
      expectedEntityKinds: [],
    },
    {
      file: "app/settings/users/page.tsx",
      expectedComponents: ["OwnerTrashModal", "OwnerRecordActionMenu"],
      expectedEntityKinds: ['entityKind="user"'],
    },
    {
      file: "app/patients/page.tsx",
      expectedComponents: ["OwnerRecordActionMenu"],
      expectedEntityKinds: ['entityKind="patient"'],
    },
    {
      file: "app/patients/[id]/page.tsx",
      expectedComponents: ["OwnerRecordActionMenu"],
      expectedEntityKinds: ['entityKind="patient"'],
    },
    {
      file: "components/hr/ContractsPanel.tsx",
      expectedComponents: ["OwnerRecordActionMenu"],
      expectedEntityKinds: ['entityKind="hr_contract"'],
    },
    {
      file: "components/hr/StaffProfileModal.tsx",
      expectedComponents: ["OwnerRecordActionMenu"],
      expectedEntityKinds: ['entityKind="hr_staff"'],
    },
    {
      file: "app/appointments/page.tsx",
      expectedComponents: ["OwnerRecordActionMenu"],
      expectedEntityKinds: ['entityKind="appointment"'],
    },
    {
      file: "app/lab/page.tsx",
      expectedComponents: ["OwnerRecordActionMenu"],
      expectedEntityKinds: ['entityKind="lab_order"'],
    },
    {
      file: "components/finance/CashShiftTab.tsx",
      expectedComponents: ["OwnerRecordActionMenu"],
      expectedEntityKinds: ['entityKind="payment"', 'entityKind="expense"'],
    },
    {
      file: "components/inventory/InventoryOverview.tsx",
      expectedComponents: ["OwnerRecordActionMenu"],
      expectedEntityKinds: ['entityKind="inventory_item"'],
    },
  ];

  for (const screen of wiredScreens) {
    it(`wires ${screen.file} cleanly without mount-time /api/owner/trash fetch`, () => {
      const source = read(screen.file);

      for (const component of screen.expectedComponents) {
        expect(source).toContain(`import { ${component} }`);
        expect(source).toContain(`<${component}`);
      }

      for (const kindAttr of screen.expectedEntityKinds) {
        expect(source).toContain(kindAttr);
      }

      // Pages must never directly fetch /api/owner/trash on mount; only the modal/menu do on user action.
      expect(source).not.toContain("/api/owner/trash");
    });
  }

  it("gates settings Owner Trash button on verified owner session without extra fetch", () => {
    const settingsSrc = read("app/settings/page.tsx");
    expect(settingsSrc).toContain("useSession()");
    expect(settingsSrc).toContain("session?.isOwner === true");
    expect(settingsSrc).toContain('data-testid="settings-open-owner-trash"');
    expect(settingsSrc).toContain("سلة محذوفات المالك (30 يومًا)");
  });

  it("wires users page with protected-owner guard, safe toggleActive alternative, and OwnerTrashModal", () => {
    const usersSrc = read("app/settings/users/page.tsx");
    expect(usersSrc).toContain("viewerIsOwner && !user.isBoundOwner");
    expect(usersSrc).toContain('entityKind="user"');
    expect(usersSrc).toContain("toggleActive(user)");
    expect(usersSrc).toContain('data-testid="users-open-owner-trash"');
  });

  it("keeps patient details OwnerRecordActionMenu inside #patient-details-panel, not compact cockpit header", () => {
    const patientFileSrc = read("app/patients/[id]/page.tsx");
    const detailsPanelIndex = patientFileSrc.indexOf('id="patient-details-panel"');
    const menuIndex = patientFileSrc.indexOf("<OwnerRecordActionMenu");
    const cockpitEndIndex = patientFileSrc.indexOf('id="patient-details-panel"');
    expect(detailsPanelIndex).toBeGreaterThan(-1);
    expect(menuIndex).toBeGreaterThan(cockpitEndIndex);
    expect(patientFileSrc).toContain('onCompleted={() => router.push("/patients")}');
  });

  it("wires ContractsPanel in table rows, details modal header, and addenda list", () => {
    const contractsSrc = read("components/hr/ContractsPanel.tsx");
    const matches = contractsSrc.match(/<OwnerRecordActionMenu\b/g) ?? [];
    expect(matches.length).toBeGreaterThanOrEqual(3);
  });

  it("supports all 7 soft-trashable entity kinds, candidates quick-select, and generic restore in OwnerTrashModal", () => {
    const modalSrc = read("components/hr/OwnerTrashModal.tsx");
    for (const kind of OWNER_TRASH_ELIGIBLE_KINDS) {
      expect(modalSrc).toContain(`"${kind}"`);
    }
    expect(modalSrc).toContain("candidates?.draftContracts");
    expect(modalSrc).toContain("candidates?.staffProfiles");
    expect(modalSrc).toContain("candidates?.patients");
    expect(modalSrc).toContain("candidates?.appointments");
    expect(modalSrc).toContain("candidates?.visits");
    expect(modalSrc).toContain("candidates?.labOrders");
    expect(modalSrc).toContain("candidates?.users");
    expect(modalSrc).toContain('data-testid="owner-trash-candidate-chips"');
    expect(modalSrc).toContain('data-testid="owner-trash-entity-filter"');
    expect(modalSrc).toContain('operation: "restore"');
  });
});
