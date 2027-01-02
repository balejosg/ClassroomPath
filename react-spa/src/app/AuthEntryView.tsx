import React from 'react';

import { Login } from '../views/Login';
import { Register } from '../views/Register';
import { ResetPassword } from '../views/ResetPassword';
import { AcceptInvitation } from '../views/AcceptInvitation';
import { ClassroomPathLandingPage } from '../views/Landing';
import { ClassroomPathPricingPage } from '../views/Pricing';
import { ClassroomPathGuideDetailPage } from '../views/GuideDetail';
import { ClassroomPathGuidesIndexPage } from '../views/GuidesIndex';
import { normalizePathname, type AuthView } from './classroom-path-auth-routing';

type AuthEntryViewProps = {
  authView: AuthView;
  pathname?: string;
  isAuthenticated?: boolean;
  onAuthenticated: () => void;
  onSetAuthView: (view: AuthView) => void;
};

export function AuthEntryView(props: AuthEntryViewProps) {
  switch (props.authView) {
    case 'register':
      return (
        <Register
          onLoginClick={() => props.onSetAuthView('login')}
          onAuthenticated={props.onAuthenticated}
        />
      );
    case 'reset-password':
      return <ResetPassword onLoginClick={() => props.onSetAuthView('login')} />;
    case 'accept-invitation':
      return (
        <AcceptInvitation
          isAuthenticated={props.isAuthenticated === true}
          onLoginClick={() => props.onSetAuthView('login')}
          onSuccess={props.onAuthenticated}
        />
      );
    case 'login':
      return (
        <Login
          onLogin={props.onAuthenticated}
          onNavigateToRegister={() => props.onSetAuthView('register')}
          onNavigateToResetPassword={() => props.onSetAuthView('reset-password')}
        />
      );
    case 'pricing':
      return <ClassroomPathPricingPage onNavigateToLogin={() => props.onSetAuthView('login')} />;
    case 'guides': {
      const normalizedPath = normalizePathname(props.pathname ?? '/guias');
      if (normalizedPath.startsWith('/guias/')) {
        const slug = normalizedPath.slice('/guias/'.length);
        return (
          <ClassroomPathGuideDetailPage
            slug={slug}
            onNavigateToLogin={() => props.onSetAuthView('login')}
          />
        );
      }
      return (
        <ClassroomPathGuidesIndexPage onNavigateToLogin={() => props.onSetAuthView('login')} />
      );
    }
    case 'landing':
    default:
      return <ClassroomPathLandingPage onNavigateToLogin={() => props.onSetAuthView('login')} />;
  }
}
