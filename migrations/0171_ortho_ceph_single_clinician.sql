-- 0171: one responsible clinician; preserve optional independent second review constraints.
ALTER TABLE ortho_case_workspaces
  DROP CONSTRAINT IF EXISTS ortho_case_workspaces_ceph_approved_requires_dual;
ALTER TABLE ortho_case_workspaces
  ADD CONSTRAINT ortho_case_workspaces_ceph_approved_requires_first
  CHECK (ceph_clinician_approved = FALSE OR
    (ceph_calibrated = TRUE AND ceph_landmark_count >= 24 AND ceph_approved_by IS NOT NULL));
