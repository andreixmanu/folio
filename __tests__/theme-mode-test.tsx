import { act, screen } from '@testing-library/react-native';
import { Text } from 'react-native';

import { useModeStore } from '@/store/mode-store';
import { useUiStore } from '@/store/ui-store';
import { darkColors, lightColors, rgbaFromHex, useTheme } from '@/theme';

import { renderWithProviders } from '../test/test-utils';

type OsScheme = 'light' | 'dark' | null;

// Appearance never emits under Jest, so this hook stands in and pushes OS changes.
jest.mock('react-native/Libraries/Utilities/useColorScheme', () => {
  const { useEffect, useState } = require('react') as typeof import('react');
  const listeners = new Set<() => void>();
  let scheme: OsScheme = 'dark';
  return {
    __esModule: true,
    __setOsScheme(next: OsScheme) {
      scheme = next;
      listeners.forEach((listener) => listener());
    },
    default: function useColorScheme(): OsScheme {
      const [value, setValue] = useState(scheme);
      useEffect(() => {
        const listener = () => setValue(scheme);
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      }, []);
      return value;
    },
  };
});

function setOsScheme(scheme: OsScheme): void {
  const mocked = jest.requireMock('react-native/Libraries/Utilities/useColorScheme') as {
    __setOsScheme: (next: OsScheme) => void;
  };
  mocked.__setOsScheme(scheme);
}

function AccentProbe() {
  const theme = useTheme();
  return (
    <>
      <Text testID="mode">{theme.mode}</Text>
      <Text testID="accent">{theme.colors.accent}</Text>
      <Text testID="accent-muted">{theme.colors.accentMuted}</Text>
      <Text testID="on-accent">{theme.colors.onAccent}</Text>
    </>
  );
}

function SchemeProbe() {
  const theme = useTheme();
  return (
    <>
      <Text testID="scheme">{theme.scheme}</Text>
      <Text testID="canvas">{theme.colors.background}</Text>
    </>
  );
}

function text(testID: string): string {
  const children = screen.getByTestId(testID).props.children;
  return typeof children === 'string' ? children : String(children);
}

describe('rgbaFromHex', () => {
  test('expands a hex accent into an rgba glow stop', () => {
    expect(rgbaFromHex('#7C6CFF', 0.26)).toBe('rgba(124,108,255,0.26)');
    expect(rgbaFromHex('#0E9F84', 0.16)).toBe('rgba(14,159,132,0.16)');
  });
});

describe('ThemeProvider mode accent', () => {
  beforeEach(() => {
    setOsScheme('dark');
    useUiStore.setState({ themeMode: 'dark' });
    useModeStore.setState({ mode: 'invest' });
  });

  test('keeps the violet accent for Investimenti', async () => {
    await renderWithProviders(<AccentProbe />);
    expect(text('mode')).toBe('invest');
    expect(text('accent')).toBe('#7C6CFF');
    expect(text('accent-muted')).toBe('rgba(124,108,255,0.18)');
    expect(text('on-accent')).toBe('#FFFFFF');
  });

  test('keeps the light violet accent for Investimenti', async () => {
    useUiStore.setState({ themeMode: 'light' });
    await renderWithProviders(<AccentProbe />);
    expect(text('accent')).toBe('#5B4BFF');
    expect(text('accent-muted')).toBe('rgba(91,75,255,0.12)');
    expect(text('on-accent')).toBe('#FFFFFF');
  });

  test('uses the teal accent when the mode is budget', async () => {
    useModeStore.setState({ mode: 'budget' });
    await renderWithProviders(<AccentProbe />);
    expect(text('mode')).toBe('budget');
    expect(text('accent')).toBe('#2EC4A6');
    expect(text('accent-muted')).toBe('rgba(46,196,166,0.16)');
    expect(text('on-accent')).toBe('#041510');
  });

  test('uses the light teal accent when the mode is budget', async () => {
    useUiStore.setState({ themeMode: 'light' });
    useModeStore.setState({ mode: 'budget' });
    await renderWithProviders(<AccentProbe />);
    expect(text('accent')).toBe('#0E9F84');
    expect(text('accent-muted')).toBe('rgba(14,159,132,0.12)');
    expect(text('on-accent')).toBe('#041510');
  });
});

describe('ThemeProvider Sistema', () => {
  beforeEach(() => {
    setOsScheme('dark');
    useUiStore.setState({ themeMode: 'system' });
    useModeStore.setState({ mode: 'invest' });
  });

  test('follows the OS scheme and updates when the OS changes', async () => {
    setOsScheme('light');
    await renderWithProviders(<SchemeProbe />);
    expect(text('scheme')).toBe('light');
    expect(text('canvas')).toBe(lightColors.background);

    await act(async () => {
      setOsScheme('dark');
    });
    expect(text('scheme')).toBe('dark');
    expect(text('canvas')).toBe(darkColors.background);

    await act(async () => {
      setOsScheme('light');
    });
    expect(text('scheme')).toBe('light');
    expect(text('canvas')).toBe(lightColors.background);
  });

  test('treats an unknown OS scheme as dark', async () => {
    setOsScheme(null);
    await renderWithProviders(<SchemeProbe />);
    expect(text('scheme')).toBe('dark');
    expect(text('canvas')).toBe(darkColors.background);
  });

  test('Chiaro and Scuro stay put when the OS scheme changes', async () => {
    setOsScheme('light');
    useUiStore.setState({ themeMode: 'dark' });
    await renderWithProviders(<SchemeProbe />);
    expect(text('scheme')).toBe('dark');

    await act(async () => {
      setOsScheme('dark');
    });
    expect(text('scheme')).toBe('dark');

    await act(async () => {
      useUiStore.setState({ themeMode: 'light' });
    });
    expect(text('scheme')).toBe('light');
    expect(text('canvas')).toBe(lightColors.background);

    await act(async () => {
      setOsScheme('light');
    });
    expect(text('scheme')).toBe('light');
  });
});
