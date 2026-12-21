import { DarkTheme, DefaultTheme, NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { ActivityIndicator, View } from 'react-native';

import ChapterDrawerScreen from '../screens/ChapterDrawerScreen';
import ChapterListScreen from '../screens/ChapterListScreen';
import EditorScreen from '../screens/EditorScreen';
import WriterScreen from '../screens/WriterScreen';
import WritingGoalsScreen from '../screens/WritingGoalsScreen';
import ProseReportScreen from '../screens/ProseReportScreen';
import ChronologyScreen from '../screens/ChronologyScreen';
import AssistantScreen from '../screens/AssistantScreen';
import ProposalsScreen from '../screens/ProposalsScreen';
import AssistantSettingsScreen from '../screens/AssistantSettingsScreen';
import BraidScreen from '../screens/BraidScreen';
import TrashScreen from '../screens/TrashScreen';
import DocumentsScreen from '../screens/DocumentsScreen';
import CharactersScreen from '../screens/CharactersScreen';
import PatchImportScreen from '../screens/PatchImportScreen';
import CharacterScreen from '../screens/CharacterScreen';
import DocumentReaderScreen from '../screens/DocumentReaderScreen';
import DocumentEditorScreen from '../screens/DocumentEditorScreen';
import DriveImportScreen from '../screens/DriveImportScreen';
import LandingScreen from '../screens/LandingScreen';
import ReaderScreen from '../screens/ReaderScreen';
import SearchScreen from '../screens/SearchScreen';
import SettingsScreen from '../screens/SettingsScreen';
import SignInScreen from '../screens/SignInScreen';
import PageScreen from '../screens/PageScreen';
import TreatmentScreen from '../screens/TreatmentScreen';
import TreatmentsScreen from '../screens/TreatmentsScreen';
import StoryboardScreen from '../screens/StoryboardScreen';
import JournalScreen from '../screens/JournalScreen';
import ReadingScreen from '../screens/ReadingScreen';
import SceneRecordScreen from '../screens/SceneRecordScreen';
import ArcScreen from '../screens/ArcScreen';
import ArcsScreen from '../screens/ArcsScreen';
import ChangeScreen from '../screens/ChangeScreen';
import BranchesScreen from '../screens/BranchesScreen';
import BranchScreen from '../screens/BranchScreen';
import ChangesScreen from '../screens/ChangesScreen';
import CompareScreen from '../screens/CompareScreen';
import RulingsScreen from '../screens/RulingsScreen';
import RulingNewScreen from '../screens/RulingNewScreen';
import RulingImpactScreen from '../screens/RulingImpactScreen';
import DecisionsScreen from '../screens/DecisionsScreen';
import JournalPageScreen from '../screens/JournalPageScreen';
import JournalScanScreen from '../screens/JournalScanScreen';
import PagesScreen from '../screens/PagesScreen';
import { useAuthStore } from '../store/authStore';
import { FONTS, useTheme } from '../theme';
import type { SignedInStackParamList } from './types';

// Mirrors the PWA's own auth-driven screen flow (index.html: auth-screen -> project-
// screen -> app root, driven by sbClient.auth.onAuthStateChange). Signed-in navigation
// (ProjectPicker -> ChapterList -> ChapterDrawer -> Editor) is a single native stack,
// unlike the PWA's single-page show/hide-panel approach -- React Navigation gives us
// back-gesture/back-button behavior for free this way.
const Stack = createNativeStackNavigator<SignedInStackParamList>();
const AuthStack = createNativeStackNavigator();

export default function RootNavigator() {
  const session = useAuthStore((s) => s.session);
  const initializing = useAuthStore((s) => s.initializing);
  const { mode, colors } = useTheme();

  const navTheme = {
    ...(mode === 'day' ? DefaultTheme : DarkTheme),
    colors: { ...(mode === 'day' ? DefaultTheme : DarkTheme).colors, background: colors.bg, card: colors.panel, border: colors.border, text: colors.text },
  };

  if (initializing) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg, alignItems: 'center', justifyContent: 'center' }}>
        <ActivityIndicator color={colors.gold} />
      </View>
    );
  }

  return (
    <NavigationContainer theme={navTheme}>
      {session ? (
        <Stack.Navigator
          screenOptions={{
            // Gold on the night bar reads 6.4:1; on the deepened day parchment it is 1.75:1
            // -- gold in name, grey in effect, and worse than the paler bar it replaces. Day
            // therefore takes `railInk`, the same hue carried down to 4.0:1, which is the fix
            // theme.ts already applies to gold on the drawer's parchment.
            headerTintColor: mode === 'night' ? colors.gold : colors.railInk,
            headerTitleStyle: { fontFamily: FONTS.heading, fontSize: 17 },
            // Not the theme's `card`, which is `panel` and is shared with every card and
            // sheet in the app. The bar gets its own colour, sampled from the drawer
            // artwork it sits directly above -- see ThemeColors.chrome.
            headerStyle: { backgroundColor: colors.chrome },
          }}
        >
          {/* The landing page owns this route now -- the project picker is one tab inside
              it (see LandingScreen), so every existing navigate('ProjectPicker') still
              lands in the right place. */}
          <Stack.Screen name="ProjectPicker" component={LandingScreen} options={{ headerShown: false }} />
          <Stack.Screen name="ChapterList" component={ChapterListScreen} options={{ title: '' }} />
          <Stack.Screen name="ChapterDrawer" component={ChapterDrawerScreen} options={{ title: 'Chapter' }} />
          <Stack.Screen name="Editor" component={EditorScreen} options={{ title: '' }} />
          <Stack.Screen name="Writer" component={WriterScreen} options={{ title: '' }} />
          <Stack.Screen name="WritingGoals" component={WritingGoalsScreen} options={{ title: 'Goals' }} />
          <Stack.Screen name="ProseReport" component={ProseReportScreen} options={{ title: 'Prose report' }} />
          <Stack.Screen name="Chronology" component={ChronologyScreen} options={{ title: 'Chronology' }} />
          <Stack.Screen name="Reader" component={ReaderScreen} options={{ headerShown: false }} />
          <Stack.Screen name="Settings" component={SettingsScreen} />
          <Stack.Screen name="Documents" component={DocumentsScreen} />
          <Stack.Screen name="Characters" component={CharactersScreen} options={{ title: 'Characters' }} />
          <Stack.Screen name="PatchImport" component={PatchImportScreen} options={{ title: 'Import a patch' }} />
          <Stack.Screen name="Character" component={CharacterScreen} options={{ title: '' }} />
          <Stack.Screen name="DocumentReader" component={DocumentReaderScreen} options={{ headerShown: false }} />
          <Stack.Screen name="DocumentEditor" component={DocumentEditorScreen} options={{ headerShown: false }} />
          <Stack.Screen name="DriveImport" component={DriveImportScreen} />
          <Stack.Screen name="Assistant" component={AssistantScreen} />
          <Stack.Screen name="Proposals" component={ProposalsScreen} />
          <Stack.Screen name="AssistantSettings" component={AssistantSettingsScreen} options={{ title: 'Assistant settings' }} />
          <Stack.Screen name="Braid" component={BraidScreen} />
          <Stack.Screen name="Trash" component={TrashScreen} />
          <Stack.Screen name="Reading" component={ReadingScreen} options={{ title: 'Reading' }} />
          <Stack.Screen name="SceneRecord" component={SceneRecordScreen} options={{ title: 'What was taken' }} />
          <Stack.Screen name="Arcs" component={ArcsScreen} options={{ title: 'Arcs' }} />
          <Stack.Screen name="Arc" component={ArcScreen} options={{ title: 'Arc' }} />
          <Stack.Screen name="Changes" component={ChangesScreen} options={{ title: 'Check a change' }} />
          <Stack.Screen name="Change" component={ChangeScreen} options={{ title: 'What it touches' }} />
          <Stack.Screen name="Branches" component={BranchesScreen} options={{ title: 'Branches' }} />
          <Stack.Screen name="Branch" component={BranchScreen} options={{ title: 'Branch' }} />
          <Stack.Screen name="Compare" component={CompareScreen} options={{ title: 'Side by side' }} />
          <Stack.Screen name="Pages" component={PagesScreen} options={{ title: 'Pages' }} />
          <Stack.Screen name="Page" component={PageScreen} options={{ headerShown: false }} />
          <Stack.Screen name="Treatments" component={TreatmentsScreen} options={{ title: 'Scenes' }} />
          <Stack.Screen name="Treatment" component={TreatmentScreen} options={{ headerShown: false }} />
          <Stack.Screen name="Storyboard" component={StoryboardScreen} options={{ title: 'Storyboard' }} />
          <Stack.Screen name="Journal" component={JournalScreen} options={{ title: 'Journal' }} />
          <Stack.Screen name="Rulings" component={RulingsScreen} options={{ title: 'Rulings' }} />
          <Stack.Screen name="RulingNew" component={RulingNewScreen} options={{ title: 'New ruling' }} />
          <Stack.Screen name="RulingImpact" component={RulingImpactScreen} options={{ title: 'Impact' }} />
          <Stack.Screen name="Decisions" component={DecisionsScreen} options={{ title: 'Decisions' }} />
          <Stack.Screen name="JournalPage" component={JournalPageScreen} options={{ headerShown: false }} />
          <Stack.Screen name="JournalScan" component={JournalScanScreen} options={{ headerShown: false }} />
          <Stack.Screen name="Search" component={SearchScreen} />
        </Stack.Navigator>
      ) : (
        <AuthStack.Navigator screenOptions={{ headerShown: false }}>
          <AuthStack.Screen name="SignIn" component={SignInScreen} />
        </AuthStack.Navigator>
      )}
    </NavigationContainer>
  );
}
