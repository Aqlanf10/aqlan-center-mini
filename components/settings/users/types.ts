import type { Role } from "@/lib/roles";
import {
  type DoctorPermissions,
  type DoctorCommissionConfig,
  PRESET_SPECIALTIES,
  PRESET_BRANCHES,
  DEFAULT_DOCTOR_PERMISSIONS,
  DEFAULT_DOCTOR_COMMISSION_CONFIG,
} from "@/lib/doctor-permissions";

export const isFinanceStaff = (role: string) => role === "cashier" || role === "accountant";

export type EditorTab = "basic" | "permissions" | "commission";

export interface ClinicServiceItem {
  id: number;
  name: string;
  category: string | null;
  priceMinor: number;
}

export interface StaffAccount {
  id: number;
  username: string;
  displayName: string;
  role: Role;
  isActive: boolean;
  specialty?: string | null;
  branch?: string | null;
  /** جهة «طبيب» المرتبطة (V2 §٣٥) — ربط الحساب بجهته للعزل الخادم. */
  partyId?: number | null;
  partyName?: string | null;
  permissions?: DoctorPermissions | null;
  receptionPermissionRevision?: string | null;
  doctorPermissionsRevision?: string | null;
  commissionConfig?: DoctorCommissionConfig | null;
  isBoundOwner?: boolean;
  createdAt: string;
}

/** جهات الأطباء من الدليل — لربط حساب الطبيب بجهته (V2 §٣٥/٣٧). */
export interface DoctorParty {
  id: number;
  name: string;
}

export interface SpecialRateDraft {
  serviceMode: "from_list" | "custom_text";
  serviceId: number | null;
  serviceName: string;
  category: string;
  percent: number;
  note: string;
}

export interface CreateUserFormState {
  username: string;
  displayName: string;
  password: string;
  role: Role;
  specialty: string;
  branch: string;
  defaultPercent: number;
  financialScope: "own_commissions_only" | "clinic_and_own";
}

export interface EditUserFormState {
  owner: object | null;
  receptionPermissionRevision?: string | null;
  doctorPermissionsRevision?: string | null;
  permissionsBaseline: DoctorPermissions;
  roleBaseline: Role;
  activationBaseline: boolean;
  commissionBaseline: DoctorCommissionConfig;
  legacyServiceRatesReadOnly: boolean;
  displayName: string;
  role: Role;
  isActive: boolean;
  specialty: string;
  branch: string;
  newPassword: string;
  permissions: DoctorPermissions;
  commissionConfig: DoctorCommissionConfig;
}

export const EMPTY_SPECIAL_RATE: SpecialRateDraft = {
  serviceMode: "from_list",
  serviceId: null,
  serviceName: "",
  category: "ortho",
  percent: 35,
  note: "",
};

export const INITIAL_CREATE_FORM: CreateUserFormState = {
  username: "",
  displayName: "",
  password: "",
  role: "doctor",
  specialty: PRESET_SPECIALTIES[0],
  branch: PRESET_BRANCHES[0],
  defaultPercent: 30,
  financialScope: "own_commissions_only",
};

export const INITIAL_EDIT_FORM: EditUserFormState = {
  owner: null,
  permissionsBaseline: DEFAULT_DOCTOR_PERMISSIONS,
  roleBaseline: "doctor",
  activationBaseline: true,
  commissionBaseline: DEFAULT_DOCTOR_COMMISSION_CONFIG,
  legacyServiceRatesReadOnly: false,
  displayName: "",
  role: "doctor",
  isActive: true,
  specialty: "",
  branch: "",
  newPassword: "",
  permissions: { ...DEFAULT_DOCTOR_PERMISSIONS },
  commissionConfig: { ...DEFAULT_DOCTOR_COMMISSION_CONFIG },
};
