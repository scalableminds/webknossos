import drawingWelcomeBack from "@images/backgrounds/login.svg";
import drawingNiceToMeetYou from "@images/backgrounds/signup.svg";
import {
  getOrganizationByInvite,
  getUsersOrganizations,
  joinOrganization,
  switchToOrganization,
} from "admin/api/organization";
import AuthenticationModal, { type AuthenticationStep } from "admin/auth/authentication_modal";
import { Button, Card, Flex, Row, Typography } from "antd";
import { AsyncButton } from "components/async_clickables";
import { useFetch } from "libs/react_helpers";
import { useWkSelector } from "libs/react_hooks";
import Toast from "libs/toast";
import { location } from "libs/window";
import { type ReactNode, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";

type InviteLayoutProps = {
  drawing?: { src: string; alt: string };
  isLoading?: boolean;
  children?: ReactNode;
};

function InviteLayout({ drawing, isLoading = false, children }: InviteLayoutProps) {
  return (
    <Row justify="center" align="middle" className="background-organelles invite-view">
      <div className={drawing != null ? "invite-content with-drawing" : "invite-content"}>
        {drawing != null ? (
          <img className="invite-drawing" src={drawing.src} alt={drawing.alt} />
        ) : null}
        <Card className="invite-card" variant="borderless" loading={isLoading}>
          <Flex vertical gap="large">
            {children}
          </Flex>
        </Card>
      </div>
    </Row>
  );
}

function InviteText({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <>
      <Typography.Title level={2} style={{ margin: 0, lineHeight: 1.3, textWrap: "balance" }}>
        {title}
      </Typography.Title>
      <Typography.Text style={{ fontSize: 16 }}>{children}</Typography.Text>
    </>
  );
}

function InvitationTitle({ organizationName }: { organizationName: string }) {
  return (
    <>
      <div style={{ fontWeight: 400 }}>You&rsquo;re invited to join</div>
      {organizationName}
    </>
  );
}

function InvalidInvite() {
  return (
    <InviteLayout>
      <InviteText title="This invitation link doesn’t work">
        It might have expired. Ask the person who invited you to send a new one.
      </InviteText>
      <Link to="/">
        <Button type="primary" size="large" block>
          Go to start page
        </Button>
      </Link>
    </InviteLayout>
  );
}

type InviteForActiveUserProps = {
  organizationName: string;
  email: string;
  onJoin: () => Promise<void>;
};

function InviteForActiveUser({ organizationName, email, onJoin }: InviteForActiveUserProps) {
  return (
    <InviteLayout drawing={{ src: drawingWelcomeBack, alt: "Waving person: Welcome back!" }}>
      <InviteText title={<InvitationTitle organizationName={organizationName} />}>
        Join to see and work on the datasets your team shares.
      </InviteText>
      <AsyncButton type="primary" size="large" block onClick={onJoin}>
        Join organization
      </AsyncButton>
      <Typography.Text style={{ color: "var(--ant-color-text-secondary)" }}>
        You&rsquo;re logged in as {email}.
      </Typography.Text>
    </InviteLayout>
  );
}

type InviteForNewVisitorProps = {
  organizationName: string;
  onAuthenticate: (step: AuthenticationStep) => void;
};

function InviteForNewVisitor({ organizationName, onAuthenticate }: InviteForNewVisitorProps) {
  return (
    <InviteLayout drawing={{ src: drawingNiceToMeetYou, alt: "Waving person: Nice to meet you!" }}>
      <InviteText title={<InvitationTitle organizationName={organizationName} />}>
        Explore and annotate large 3D image datasets with your team, right in your browser.
      </InviteText>
      <Flex vertical gap="small">
        <Button type="primary" size="large" block onClick={() => onAuthenticate("Register")}>
          Create account and join
        </Button>
        <Button size="large" block onClick={() => onAuthenticate("Login")}>
          I already have an account
        </Button>
      </Flex>
    </InviteLayout>
  );
}

export default function AcceptInviteView() {
  const activeUser = useWkSelector((state) => state.activeUser);
  const { token = "" } = useParams();
  const navigate = useNavigate();

  const [isAuthenticationModalOpen, setIsAuthenticationModalOpen] = useState(false);
  const [authenticationStep, setAuthenticationStep] = useState<AuthenticationStep>("Register");
  const [targetOrganization, exception] = useFetch(
    async () => {
      try {
        return [await getOrganizationByInvite(token), null];
      } catch (exc) {
        return [null, exc];
      }
    },
    [null, null],
    [token],
  );

  if (exception != null) {
    return <InvalidInvite />;
  }

  if (targetOrganization == null) {
    return <InviteLayout isLoading />;
  }

  const organizationName = targetOrganization.name || targetOrganization.id;

  const onSuccessfulJoin = (userJustRegistered: boolean = false) => {
    navigate("/dashboard");

    if (userJustRegistered) {
      // Since the user just registered, the organization is already active.
      Toast.success(`You successfully joined ${organizationName}.`);
      location.reload();
    } else {
      Toast.success(`You successfully joined ${organizationName}. Switching to it now...`);
      switchToOrganization(targetOrganization.id);
    }
  };

  const onClickJoin = async () => {
    // Fetch the memberships here, since the user might have logged in just now.
    const usersOrganizations = await getUsersOrganizations();
    if (usersOrganizations.some((organization) => organization.id === targetOrganization.id)) {
      Toast.info(`You are already a member of ${organizationName}. Switching to it now...`);
      navigate("/dashboard");
      await switchToOrganization(targetOrganization.id);
      return;
    }

    await joinOrganization(token);
    onSuccessfulJoin();
  };

  const openAuthenticationModal = (step: AuthenticationStep) => {
    setAuthenticationStep(step);
    setIsAuthenticationModalOpen(true);
  };

  return (
    <>
      <AuthenticationModal
        // Remount when the step changes, since the modal only reads initialStep on mount.
        key={authenticationStep}
        initialStep={authenticationStep}
        alertMessage={`Please register or login to join ${organizationName}.`}
        inviteToken={token}
        onLoggedIn={async (userJustRegistered) => {
          setIsAuthenticationModalOpen(false);

          if (!userJustRegistered) {
            await onClickJoin();
          } else {
            // The user already joined the organization when they registered. All that is
            // left to do is to notify them and reload the page.
            onSuccessfulJoin(userJustRegistered);
          }
        }}
        onCancel={() => setIsAuthenticationModalOpen(false)}
        isOpen={isAuthenticationModalOpen}
      />
      {activeUser != null ? (
        <InviteForActiveUser
          organizationName={organizationName}
          email={activeUser.email}
          onJoin={onClickJoin}
        />
      ) : (
        <InviteForNewVisitor
          organizationName={organizationName}
          onAuthenticate={openAuthenticationModal}
        />
      )}
    </>
  );
}
