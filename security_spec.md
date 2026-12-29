# Security Specification — ANYER Tu Tienda Online

## 1. Data Invariants
1. **Default Deny**: All undefined paths reject read and write operations.
2. **Admin RBAC**: Only authenticated Google accounts with `email_verified == true` matching the bootstrapped owner email (`lugojose424@gmail.com`) or present in `/admins/{uid}` may mutate `/products`, `/categories`, `/settings/store`, or `/admins`, and may read/list/update/delete `/sales`.
3. **Public Storefront Reads**: Shoppers may read `/products`, `/categories`, and `/settings/store` (single `get` only; no `list` on `/settings`).
4. **PII Isolation**: Customer orders in `/sales` contain PII (`customerName`, `customerPhone`, `customerAddress`). Only verified admins can `get`, `list`, `update`, or `delete` `/sales`. Unauthenticated shoppers may only `create` a new `/sales/{saleId}` with `status == 'pendiente'` and `source == 'whatsapp'`, strict field allowlists, bounded line items (1..25), and server timestamps (`request.time`).
5. **Immutable Identity & Timestamps**: `ownerId` and `createdAt` cannot be modified after creation. `createdAt == request.time` on create; `updatedAt == request.time` on create and update.
6. **Strict Schema & Size Bounds**: Every string has `.size()` limits, every ID matches `^[a-zA-Z0-9_\-]+$`, arrays are bounded (`variants <= 30`, `images <= 5`, `items <= 25`), and `hasAll`/`hasOnly` blocks shadow fields on create while `affectedKeys().hasOnly(...)` restricts update mutations.

## 2. The "Dirty Dozen" Payloads (Expected: PERMISSION_DENIED)
1. **Unauthenticated Product Create**: Anonymous client creates `/products/p-hack`.
2. **Spoofed Admin Email (Unverified)**: User with `email == 'lugojose424@gmail.com'` and `email_verified == false` writes `/settings/store`.
3. **Shadow Field Injection**: Admin creates `/products/p-1` including ghost field `isFeaturedHack: true`.
4. **ID Poisoning**: Admin creates `/products/bad id with spaces!` or 200-char document ID.
5. **Negative Price / Stock**: Admin creates `/products/p-1` with `price: -5` or `stock: -1`.
6. **Unbounded Images Array**: Admin creates `/products/p-1` with 6 images.
7. **Sales PII Scraping**: Non-admin executes `list` or `get` on `/sales`.
8. **Pre-Confirmed Public Order**: Non-admin creates `/sales/PED-1` with `status: 'efectiva'` instead of `'pendiente'`.
9. **Spoofed Timestamp**: Client creates `/sales/PED-1` with client-forged `createdAt` instead of `request.time`.
10. **Owner ID Tampering on Update**: Admin updates `/products/p-1` changing `ownerId` to a different UID.
11. **Self-Privilege Escalation**: Non-admin creates `/admins/{ownUid}` to grant themselves admin role.
12. **Oversized Sale Line Items**: Public client submits `/sales/PED-2` with 26 items or a 5,000-char `customerAddress`.
