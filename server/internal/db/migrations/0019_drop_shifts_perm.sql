-- Shifts and attendance isn't built yet; the permission for it is gone, so roles stop carrying it.
UPDATE roles SET permissions = array_remove(permissions, 'shifts.manage') WHERE 'shifts.manage' = ANY(permissions);
