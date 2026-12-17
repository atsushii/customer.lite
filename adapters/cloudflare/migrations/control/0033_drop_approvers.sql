-- SPDX-License-Identifier: AGPL-3.0-only
-- A workspace's approvers are its admins, read from memberships (ADR 0041). The
-- addresses the operator provisioned are no longer read.
DROP TABLE approvers;
