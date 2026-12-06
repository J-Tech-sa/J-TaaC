export const manualOpenApiSpec = {
  openapi: '3.1.0',
  info: {
    title: 'Without-SDK Unified Enterprise API',
    version: '1.0.0',
    description: 'Manually wired REST API specification for tax, seat booking, and task board without J-TaaC SDK',
  },
  paths: {
    '/api/customers': {
      post: {
        summary: 'Register a new customer with PII validation',
        operationId: 'customer_register',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['customerId', 'fullName', 'nationalId', 'iban', 'email'],
                properties: {
                  customerId: { type: 'string' },
                  fullName: { type: 'string' },
                  nationalId: { type: 'string', pattern: '^[12]\\d{9}$' },
                  iban: { type: 'string', pattern: '^SA\\d{22}$' },
                  email: { type: 'string', format: 'email' },
                },
              },
            },
          },
        },
        responses: {
          '201': {
            description: 'Customer registered with masked PII',
          },
          '400': { description: 'Validation failed' },
          '403': { description: 'Auditor forbidden' },
        },
      },
    },
    '/api/customers/{id}': {
      get: {
        summary: 'Lookup customer by ID',
        operationId: 'customer_lookup',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'raw', in: 'query', required: false, schema: { type: 'boolean' } },
        ],
        responses: {
          '200': { description: 'Customer details' },
          '404': { description: 'Not found' },
        },
      },
    },
    '/api/invoices': {
      post: {
        summary: 'Issue a tax invoice with 15% VAT and TLV QR payload',
        operationId: 'invoice_issue',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['customerId', 'subtotalCents'],
                properties: {
                  customerId: { type: 'string' },
                  subtotalCents: { type: 'integer', minimum: 0 },
                  discountCents: { type: 'integer', minimum: 0 },
                },
              },
            },
          },
        },
        responses: {
          '201': { description: 'Invoice issued with undoToken' },
          '403': { description: 'Forbidden' },
        },
      },
    },
    '/api/invoices/{id}/discount': {
      post: {
        summary: 'Apply discount to invoice with optimistic concurrency and dryRun preview',
        operationId: 'invoice_applyDiscount',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'dryRun', in: 'query', schema: { type: 'boolean' } },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['discountCents'],
                properties: {
                  discountCents: { type: 'integer', minimum: 0 },
                  expectedVersion: { type: 'integer' },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'Discount applied or dry-run diff returned' },
          '409': { description: 'Version conflict' },
        },
      },
    },
    '/api/seats/reserve': {
      post: {
        summary: 'Reserve event seat with entry pass QR and concurrency protection',
        operationId: 'seat_reserve',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['seatNumber', 'attendeeName', 'email', 'phone'],
                properties: {
                  seatNumber: { type: 'string' },
                  attendeeName: { type: 'string' },
                  email: { type: 'string', format: 'email' },
                  phone: { type: 'string' },
                },
              },
            },
          },
        },
        responses: {
          '201': { description: 'Seat reserved with undoToken' },
          '409': { description: 'Seat already reserved' },
        },
      },
    },
    '/api/bookings/{id}/send-sms': {
      post: {
        summary: 'Send irreversible external SMS confirmation (requires supervisor flag)',
        operationId: 'booking_sendConfirmationSms',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['supervisorConfirmed'],
                properties: {
                  supervisorConfirmed: { type: 'boolean' },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'SMS dispatched' },
          '400': { description: 'Supervisor confirmation missing' },
        },
      },
    },
    '/api/tasks': {
      post: {
        summary: 'Create task card',
        operationId: 'task_create',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['title', 'assignee'],
                properties: {
                  title: { type: 'string' },
                  column: { type: 'string', enum: ['Backlog', 'This Week', 'Next Week', 'Done'] },
                  assignee: { type: 'string' },
                },
              },
            },
          },
        },
        responses: {
          '201': { description: 'Task created' },
        },
      },
    },
    '/api/tasks/bulk-move': {
      post: {
        summary: 'Atomically move a batch of tasks with preview and reversible undoToken',
        operationId: 'task_bulkMove',
        parameters: [{ name: 'dryRun', in: 'query', schema: { type: 'boolean' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['taskIds', 'targetColumn'],
                properties: {
                  taskIds: { type: 'array', items: { type: 'string' } },
                  targetColumn: { type: 'string', enum: ['Backlog', 'This Week', 'Next Week', 'Done'] },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'Tasks moved or dry-run diff' },
        },
      },
    },
    '/api/board/summary': {
      get: {
        summary: 'Get summary of tasks on board across columns',
        operationId: 'board_summary',
        responses: {
          '200': { description: 'Column counts and totals' },
          '403': { description: 'Forbidden' },
        },
      },
    },
    '/api/undo': {
      post: {
        summary: 'Rollback a previous mutating action using an undoToken',
        operationId: 'system_undo',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['undoToken'],
                properties: {
                  undoToken: { type: 'string' },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'Restored state' },
          '400': { description: 'Invalid token' },
        },
      },
    },
  },
};
