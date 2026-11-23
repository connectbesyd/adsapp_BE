import { assignableAdminRoles, canManageAdminRole, type UserRole } from '@adsapp/shared';

describe('admin hierarchy (A-02)', () => {
  const roles: UserRole[] = ['super_admin', 'admin', 'manager', 'support'];
  /** Who may manage whom: rows = actor, columns = target (super_admin, admin, manager, support). */
  const expected: Record<string, boolean[]> = {
    super_admin: [false, true, true, true],
    admin: [false, false, true, true],
    manager: [false, false, false, true],
    support: [false, false, false, false],
  };

  it.each(roles)('%s manages only the roles below it, never the super admin', (actor) => {
    expect(roles.map((target) => canManageAdminRole(actor, target))).toEqual(expected[actor]);
  });

  it('gives no admin rights to shop and end-user accounts', () => {
    for (const actor of ['user', 'owner', 'staff'] as UserRole[]) {
      expect(roles.some((target) => canManageAdminRole(actor, target))).toBe(false);
    }
    expect(canManageAdminRole('super_admin', 'owner')).toBe(false);
  });

  it('lists the roles each level can give', () => {
    expect(assignableAdminRoles('super_admin')).toEqual(['admin', 'manager', 'support']);
    expect(assignableAdminRoles('admin')).toEqual(['manager', 'support']);
    expect(assignableAdminRoles('manager')).toEqual(['support']);
    expect(assignableAdminRoles('support')).toEqual([]);
  });
});
