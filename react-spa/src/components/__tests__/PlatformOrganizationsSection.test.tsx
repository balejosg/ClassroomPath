import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import { PlatformOrganizationsSection } from '../PlatformOrganizationsSection';
import { downloadJsonFile } from '../platform-admin-download';
import { ClassroomPathI18nProvider } from '../../i18n/classroompath-i18n';

const { mockExport, mockDelete } = vi.hoisted(() => ({
  mockExport: vi.fn(),
  mockDelete: vi.fn(),
}));

let searchState: any;
let previewState: any;

vi.mock('../../lib/hooks', () => ({
  usePlatformOrganizationSearch: vi.fn(() => searchState),
  usePlatformOrganizationDeletionPreview: vi.fn(() => previewState),
  usePlatformExportOrganization: vi.fn(() => ({
    mutateAsync: mockExport,
    isPending: false,
  })),
  usePlatformDeleteOrganization: vi.fn(() => ({
    mutateAsync: mockDelete,
    isPending: false,
  })),
}));

const previewBase = {
  organizationId: 'org_1',
  name: 'Colegio Águila',
  counts: {
    users: 2,
    people: 2,
    classrooms: 1,
    groups: 1,
    rules: 3,
    machines: 0,
    requests: 1,
    schedules: 1,
    invitations: 1,
  },
  reasons: [] as string[],
  canDelete: true,
};

function renderSection() {
  return render(
    <ClassroomPathI18nProvider locale="es">
      <PlatformOrganizationsSection />
    </ClassroomPathI18nProvider>
  );
}

async function selectSchool() {
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'aguila' } });
  const schoolButton = await screen.findByRole('button', { name: 'Colegio Águila' });
  fireEvent.click(schoolButton);
}

describe('PlatformOrganizationsSection', () => {
  let clickedDownloads: Array<{ download: string; href: string }>;
  let clickSpy: ReturnType<typeof vi.spyOn>;
  let searchRefetch: ReturnType<typeof vi.fn>;
  let previewRefetch: ReturnType<typeof vi.fn>;
  let createObjectUrlSpy: ReturnType<typeof vi.fn>;
  let revokeObjectUrlSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    clickedDownloads = [];
    searchRefetch = vi.fn().mockResolvedValue(undefined);
    previewRefetch = vi.fn().mockResolvedValue(undefined);
    searchState = {
      data: [{ id: 'org_1', name: 'Colegio Águila', createdAt: null }],
      isLoading: false,
      isError: false,
      refetch: searchRefetch,
    };
    previewState = {
      data: previewBase,
      isLoading: false,
      isError: false,
      refetch: previewRefetch,
    };
    mockExport.mockResolvedValue({ formatVersion: 1, exportedAt: '2027-01-01T00:00:00Z' });
    mockDelete.mockResolvedValue({
      organizationId: 'org_1',
      deletedAt: '2027-01-01T00:00:00Z',
      userIds: [],
      classroomIds: [],
      groupIds: [],
      counts: {},
    });
    createObjectUrlSpy = vi.fn(() => 'blob:download');
    revokeObjectUrlSpy = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: createObjectUrlSpy,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      value: revokeObjectUrlSpy,
    });
    clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement
    ) {
      clickedDownloads.push({ download: this.download, href: this.href });
    });
  });

  afterEach(() => {
    clickSpy.mockRestore();
  });

  it('shows the summary, downloads data and enables deletion only with the exact name', async () => {
    renderSection();
    await selectSchool();

    expect(screen.getByText(/2 personas/)).toBeInTheDocument();
    expect(screen.getByText(/3 reglas/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Descargar datos' }));
    await waitFor(() => expect(mockExport).toHaveBeenCalledWith({ organizationId: 'org_1' }));
    expect(clickedDownloads).toContainEqual({
      download: 'org_1-datos.json',
      href: 'blob:download',
    });

    fireEvent.click(screen.getByRole('button', { name: 'Borrar centro' }));
    expect(screen.getByRole('dialog', { name: 'Borrar centro' })).toBeInTheDocument();
    const confirmButton = screen.getByRole('button', { name: 'Borrar centro para siempre' });
    expect(confirmButton).toBeDisabled();

    const input = screen.getByLabelText('Nombre del centro');
    fireEvent.change(input, { target: { value: 'colegio águila' } });
    expect(confirmButton).toBeDisabled();
    fireEvent.change(input, { target: { value: 'Colegio  Águila' } });
    expect(confirmButton).toBeDisabled();
    fireEvent.change(input, { target: { value: 'Colegio Águila' } });
    expect(confirmButton).toBeEnabled();

    fireEvent.click(confirmButton);
    await waitFor(() =>
      expect(mockDelete).toHaveBeenCalledWith({
        organizationId: 'org_1',
        confirmationName: 'Colegio Águila',
      })
    );
    expect(await screen.findByRole('status')).toHaveTextContent(/90 días/);
    expect(clickedDownloads).toContainEqual({
      download: 'org_1-justificante-borrado.json',
      href: 'blob:download',
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(searchRefetch).toHaveBeenCalled();

    const downloadsBeforeRetry = clickedDownloads.length;
    fireEvent.click(screen.getByRole('button', { name: 'Descargar otra vez' }));
    expect(clickedDownloads.length).toBe(downloadsBeforeRetry + 1);
    expect(clickedDownloads.at(-1)).toEqual({
      download: 'org_1-justificante-borrado.json',
      href: 'blob:download',
    });

    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('refreshes the preview when deletion is refused so the new reason appears', async () => {
    mockDelete.mockRejectedValueOnce(new Error('refused'));
    previewRefetch = vi.fn(async () => {
      previewState = {
        data: {
          ...previewBase,
          reasons: ['organization_has_machines'],
          canDelete: false,
        },
        isLoading: false,
        isError: false,
        refetch: previewRefetch,
      };
      return { data: previewState.data };
    });
    previewState.refetch = previewRefetch;
    renderSection();
    await selectSchool();

    fireEvent.click(screen.getByRole('button', { name: 'Borrar centro' }));
    fireEvent.change(screen.getByLabelText('Nombre del centro'), {
      target: { value: 'Colegio Águila' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Borrar centro para siempre' }));

    await waitFor(() => expect(previewRefetch).toHaveBeenCalled());
    const dialog = screen.getByRole('dialog', { name: 'Borrar centro' });
    expect(dialog).toHaveTextContent(/todavía tiene equipos en sus aulas/);
    expect(
      screen.queryByRole('button', { name: 'Borrar centro para siempre' })
    ).not.toBeInTheDocument();
  });

  it('waits before revoking the download URL', () => {
    vi.useFakeTimers();
    try {
      downloadJsonFile('prueba.json', { ok: true });
      expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);
      expect(revokeObjectUrlSpy).not.toHaveBeenCalled();
      vi.advanceTimersByTime(60_000);
      expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:download');
    } finally {
      vi.useRealTimers();
    }
  });

  it('explains blocking reasons and hides the delete confirmation button', async () => {
    previewState = {
      data: {
        ...previewBase,
        reasons: ['organization_has_machines', 'organization_has_stripe_billing'],
        canDelete: false,
      },
      isLoading: false,
      isError: false,
    };
    renderSection();
    await selectSchool();

    fireEvent.click(screen.getByRole('button', { name: 'Borrar centro' }));
    const dialog = screen.getByRole('dialog', { name: 'Borrar centro' });
    expect(dialog).toHaveTextContent(/todavía tiene equipos en sus aulas/);
    expect(dialog).toHaveTextContent(/registros de pago con Stripe/);
    expect(
      screen.queryByRole('button', { name: 'Borrar centro para siempre' })
    ).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Nombre del centro')).not.toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
