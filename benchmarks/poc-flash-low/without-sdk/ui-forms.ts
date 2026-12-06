// UI Form definitions generated manually for React/web frontends

export interface FormField {
  name: string;
  label: string;
  type: 'text' | 'number' | 'email' | 'select' | 'checkbox';
  required: boolean;
  pattern?: string;
  options?: string[];
  helperText?: string;
}

export interface FormConfig {
  formId: string;
  title: string;
  submitUrl: string;
  method: 'POST' | 'PUT';
  fields: FormField[];
}

export const customerRegisterForm: FormConfig = {
  formId: 'customer-register-form',
  title: 'Register Customer (ZATCA / Saudi PDPL Compliant)',
  submitUrl: '/api/customers',
  method: 'POST',
  fields: [
    { name: 'customerId', label: 'Customer ID', type: 'text', required: true },
    { name: 'fullName', label: 'Full Name', type: 'text', required: true },
    { name: 'nationalId', label: 'Saudi National ID / Iqama', type: 'text', required: true, pattern: '^[12]\\d{9}$', helperText: '10 digits starting with 1 or 2' },
    { name: 'iban', label: 'Saudi IBAN', type: 'text', required: true, pattern: '^SA\\d{22}$', helperText: 'SA followed by 22 digits' },
    { name: 'email', label: 'Email Address', type: 'email', required: true },
  ],
};

export const issueInvoiceForm: FormConfig = {
  formId: 'issue-invoice-form',
  title: 'Issue Tax Invoice',
  submitUrl: '/api/invoices',
  method: 'POST',
  fields: [
    { name: 'customerId', label: 'Customer ID', type: 'text', required: true },
    { name: 'subtotalCents', label: 'Subtotal (in Halalas/Cents)', type: 'number', required: true },
    { name: 'discountCents', label: 'Discount (in Halalas/Cents)', type: 'number', required: false },
  ],
};

export const reserveSeatForm: FormConfig = {
  formId: 'reserve-seat-form',
  title: 'Reserve Event / Flight Seat',
  submitUrl: '/api/seats/reserve',
  method: 'POST',
  fields: [
    { name: 'seatNumber', label: 'Seat Number', type: 'text', required: true, helperText: 'e.g. A-12' },
    { name: 'attendeeName', label: 'Attendee Name', type: 'text', required: true },
    { name: 'email', label: 'Email', type: 'email', required: true },
    { name: 'phone', label: 'Phone', type: 'text', required: true },
  ],
};

export const taskCreateForm: FormConfig = {
  formId: 'task-create-form',
  title: 'Create Task Card',
  submitUrl: '/api/tasks',
  method: 'POST',
  fields: [
    { name: 'title', label: 'Task Title', type: 'text', required: true },
    { name: 'column', label: 'Board Column', type: 'select', required: true, options: ['Backlog', 'This Week', 'Next Week', 'Done'] },
    { name: 'assignee', label: 'Assignee', type: 'text', required: true },
  ],
};

export const taskBulkMoveForm: FormConfig = {
  formId: 'task-bulk-move-form',
  title: 'Bulk Move Tasks',
  submitUrl: '/api/tasks/bulk-move',
  method: 'POST',
  fields: [
    { name: 'taskIds', label: 'Task IDs (comma separated)', type: 'text', required: true },
    { name: 'targetColumn', label: 'Target Column', type: 'select', required: true, options: ['Backlog', 'This Week', 'Next Week', 'Done'] },
  ],
};
