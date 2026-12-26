import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

import GoogleLoginButton from '../GoogleLoginButton';

const mockFetch = vi.fn();
const mockInitialize = vi.fn();
const mockRenderButton = vi.fn();
const mockPrompt = vi.fn();
const mockReportError = vi.fn();

vi.mock('../../lib/reportError', () => ({
  reportError: (...args: unknown[]) => mockReportError(...args),
}));

describe('GoogleLoginButton', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('fetch', mockFetch);

    window.google = {
      accounts: {
        id: {
          initialize: mockInitialize,
          renderButton: mockRenderButton,
          prompt: mockPrompt,
        },
      },
    } as typeof window.google;

    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ googleClientId: 'client-id-123' }),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    document.head.innerHTML = '';
    delete window.google;
  });

  it('renders the Google button once config and SDK are ready', async () => {
    mockRenderButton.mockImplementation((element: HTMLElement) => {
      element.appendChild(document.createElement('iframe'));
    });

    render(<GoogleLoginButton onSuccess={vi.fn()} />);

    await waitFor(() => {
      expect(mockInitialize).toHaveBeenCalledTimes(1);
      expect(mockRenderButton).toHaveBeenCalledTimes(1);
    });

    expect(screen.getByTestId('google-signin-btn').childElementCount).toBeGreaterThan(0);
    expect(screen.getByTestId('google-signin-btn')).not.toHaveClass('opacity-0');
    expect(screen.queryByRole('button', { name: /retry google/i })).not.toBeInTheDocument();
  });

  it('keeps the rendered Google button visible across parent re-renders', async () => {
    mockRenderButton.mockImplementation((element: HTMLElement) => {
      element.appendChild(document.createElement('iframe'));
    });

    const { rerender } = render(<GoogleLoginButton onSuccess={vi.fn()} />);

    await waitFor(() => {
      expect(mockInitialize).toHaveBeenCalledTimes(1);
      expect(mockRenderButton).toHaveBeenCalledTimes(1);
    });

    for (let renderCount = 0; renderCount < 10; renderCount += 1) {
      rerender(<GoogleLoginButton onSuccess={vi.fn()} />);
    }

    await waitFor(() => {
      expect(screen.getByTestId('google-signin-btn')).not.toHaveClass('opacity-0');
    });

    expect(mockInitialize).toHaveBeenCalledTimes(1);
    expect(mockRenderButton).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('google-signin-btn').childElementCount).toBeGreaterThan(0);
  });

  it('reveals the Google button when the SDK paints it after the first poll', async () => {
    mockRenderButton.mockImplementation((element: HTMLElement) => {
      window.setTimeout(() => {
        element.appendChild(document.createElement('iframe'));
      }, 300);
    });

    render(<GoogleLoginButton onSuccess={vi.fn()} />);

    await waitFor(
      () => {
        expect(screen.getByTestId('google-signin-btn').childElementCount).toBeGreaterThan(0);
        expect(screen.getByTestId('google-signin-btn')).not.toHaveClass('opacity-0');
      },
      { timeout: 3000 }
    );
  });

  it('retries rendering when Google does not paint the button on the first attempt', async () => {
    mockRenderButton
      .mockImplementationOnce(() => {})
      .mockImplementation((element: HTMLElement) => {
        element.appendChild(document.createElement('iframe'));
      });

    render(<GoogleLoginButton onSuccess={vi.fn()} />);

    await waitFor(
      () => {
        expect(mockRenderButton).toHaveBeenCalledTimes(2);
      },
      { timeout: 3000 }
    );
  });

  it('shows a retry action when Google never renders the button and recovers on retry', async () => {
    mockRenderButton.mockImplementation(() => {});

    render(<GoogleLoginButton onSuccess={vi.fn()} />);

    expect(
      await screen.findByRole('button', { name: /retry google/i }, { timeout: 3000 })
    ).toBeInTheDocument();
    expect(mockReportError).toHaveBeenCalled();

    mockRenderButton.mockImplementation((element: HTMLElement) => {
      element.appendChild(document.createElement('iframe'));
    });

    fireEvent.click(screen.getByRole('button', { name: /retry google/i }));

    await waitFor(
      () => {
        expect(screen.getByTestId('google-signin-btn').childElementCount).toBeGreaterThan(0);
      },
      { timeout: 3000 }
    );
  });

  it('surfaces bootstrap failures when the runtime config request fails', async () => {
    mockFetch.mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({}),
    });

    render(<GoogleLoginButton onSuccess={vi.fn()} />);

    expect(
      await screen.findByRole('button', { name: /retry google/i }, { timeout: 3000 })
    ).toBeInTheDocument();
    expect(mockReportError).toHaveBeenCalledWith(
      'Failed to prepare Google login button',
      expect.any(Error),
      expect.objectContaining({ action: 'google-button-bootstrap' })
    );
  });

  it('surfaces render exceptions and keeps the retry action available', async () => {
    mockRenderButton.mockImplementation(() => {
      throw new Error('render exploded');
    });

    render(<GoogleLoginButton onSuccess={vi.fn()} />);

    expect(
      await screen.findByRole('button', { name: /retry google/i }, { timeout: 3000 })
    ).toBeInTheDocument();
    expect(mockReportError).toHaveBeenCalledWith(
      'Failed to render Google login button',
      expect.any(Error),
      expect.objectContaining({ action: 'google-button-render' })
    );
  });

  describe('width', () => {
    let available = 0;
    let resize: () => void = () => undefined;
    const disconnect = vi.fn();

    const drawnWidths = () =>
      mockRenderButton.mock.calls.map(([, options]) => (options as { width: string }).width);

    const resizeTo = (containerWidth: number) => {
      available = containerWidth;
      act(() => {
        resize();
      });
    };

    beforeEach(() => {
      mockRenderButton.mockImplementation((element: HTMLElement) => {
        element.appendChild(document.createElement('iframe'));
      });
      vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => available);
      vi.stubGlobal(
        'ResizeObserver',
        class {
          constructor(callback: () => void) {
            resize = callback;
          }
          observe = vi.fn();
          disconnect = disconnect;
        }
      );
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it.each([
      [180, '200'],
      [232, '232'],
      [280, '280'],
      [500, '300'],
    ])('in a container of %i px asks Google for %s px', async (containerWidth, width) => {
      available = containerWidth;

      render(<GoogleLoginButton onSuccess={vi.fn()} />);

      await waitFor(() => {
        expect(drawnWidths()).toEqual([width]);
      });
    });

    it('draws again only when a resize changes the button width', async () => {
      available = 500;
      render(<GoogleLoginButton onSuccess={vi.fn()} />);
      await waitFor(() => {
        expect(drawnWidths()).toEqual(['300']);
      });

      for (const containerWidth of [400, 250, 250, 0, 600]) {
        resizeTo(containerWidth);
      }

      expect(drawnWidths()).toEqual(['300', '250', '300']);
      expect(screen.getByTestId('google-signin-btn')).not.toHaveClass('opacity-0');
    });

    it('draws the full button while it has no room, then the one that fits', async () => {
      available = 0;
      render(<GoogleLoginButton onSuccess={vi.fn()} />);
      await waitFor(() => {
        expect(drawnWidths()).toEqual(['300']);
      });

      resizeTo(232);

      expect(drawnWidths()).toEqual(['300', '232']);
    });

    it('stops watching the container when it unmounts', async () => {
      available = 300;
      const { unmount } = render(<GoogleLoginButton onSuccess={vi.fn()} />);
      await waitFor(() => {
        expect(drawnWidths()).toEqual(['300']);
      });
      disconnect.mockClear();

      unmount();

      expect(disconnect).toHaveBeenCalled();
    });
  });
});
