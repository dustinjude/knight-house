#include "KHCastSubsystem.h"

#include "KHProfileSave.h"
#include "KnightHouseUE5.h"
#include "Dom/JsonObject.h"
#include "Engine/Engine.h"
#include "Engine/GameInstance.h"
#include "Engine/World.h"
#include "HAL/IConsoleManager.h"
#include "Kismet/GameplayStatics.h"
#include "Misc/FileHelper.h"
#include "Misc/Paths.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"

namespace
{
	FName NameField(const TSharedPtr<FJsonObject>& Obj, const TCHAR* Field)
	{
		FString Value;
		return Obj->TryGetStringField(Field, Value) && !Value.IsEmpty() ? FName(*Value) : NAME_None;
	}

	FString StringField(const TSharedPtr<FJsonObject>& Obj, const TCHAR* Field)
	{
		FString Value;
		Obj->TryGetStringField(Field, Value); // stays empty for missing or null
		return Value;
	}

	const TCHAR* const KHProfileSlot = TEXT("KH_Profile");
	const FName KHDogRig(TEXT("quadruped_dog"));
	const FName KHSelectResidents(TEXT("residents"));
	const FName KHSelectAllHumans(TEXT("all_humans"));
	const FName KHSelectList(TEXT("list"));

	void ParseLinks(const TSharedPtr<FJsonObject>& Obj, const TCHAR* Field, TArray<FKHCharacterLink>& Out)
	{
		const TArray<TSharedPtr<FJsonValue>>* Array = nullptr;
		if (!Obj->TryGetArrayField(Field, Array))
		{
			return;
		}
		for (const TSharedPtr<FJsonValue>& Value : *Array)
		{
			const TSharedPtr<FJsonObject>* LinkObj = nullptr;
			if (Value.IsValid() && Value->TryGetObject(LinkObj))
			{
				FKHCharacterLink Link;
				Link.Id = NameField(*LinkObj, TEXT("id"));
				Link.Relation = StringField(*LinkObj, TEXT("relation"));
				(*LinkObj)->TryGetBoolField(TEXT("alliance"), Link.bAlliance);
				if (!Link.Id.IsNone()) { Out.Add(MoveTemp(Link)); }
			}
		}
	}

	bool ParseCharacter(const TSharedPtr<FJsonObject>& Obj, FKHCharacterSeed& Out)
	{
		Out.Id = NameField(Obj, TEXT("id"));
		Out.Name = StringField(Obj, TEXT("name"));
		if (Out.Id.IsNone() || Out.Name.IsEmpty())
		{
			return false;
		}
		Out.Disambiguation = StringField(Obj, TEXT("disambiguation"));
		Out.Group = NameField(Obj, TEXT("group"));
		Obj->TryGetBoolField(TEXT("isResident"), Out.bIsResident);

		double Number = 0.0;
		if (Obj->TryGetNumberField(TEXT("bedroomNumber"), Number)) { Out.BedroomNumber = FMath::RoundToInt32(Number); }
		if (Obj->TryGetNumberField(TEXT("recklessLevel"), Number)) { Out.RecklessLevel = FMath::Clamp(static_cast<float>(Number), 0.f, 100.f); }
		if (Obj->TryGetNumberField(TEXT("loyaltyBaseline"), Number)) { Out.LoyaltyBaseline = FMath::Clamp(static_cast<float>(Number), 0.f, 100.f); }

		Out.Archetype = NameField(Obj, TEXT("archetype"));
		Out.Rig = NameField(Obj, TEXT("rig"));
		Out.RigTier = NameField(Obj, TEXT("rigTier"));
		Out.MetaHumanPreset = StringField(Obj, TEXT("metaHumanPreset"));
		Out.RigPreset = StringField(Obj, TEXT("rigPreset"));

		ParseLinks(Obj, TEXT("familyLinks"), Out.FamilyLinks);
		ParseLinks(Obj, TEXT("relationshipLinks"), Out.RelationshipLinks);

		const TArray<TSharedPtr<FJsonValue>>* Array = nullptr;
		if (Obj->TryGetArrayField(TEXT("roles"), Array))
		{
			for (const TSharedPtr<FJsonValue>& Value : *Array)
			{
				FString Role;
				if (Value.IsValid() && Value->TryGetString(Role)) { Out.Roles.Add(FName(*Role)); }
			}
		}
		return true;
	}

	FAutoConsoleCommandWithWorld GReloadCastCommand(
		TEXT("KH.Cast.Reload"),
		TEXT("Re-read data/cast_seed.json without restarting."),
		FConsoleCommandWithWorldDelegate::CreateLambda([](UWorld* World)
		{
			UGameInstance* GameInstance = World ? World->GetGameInstance() : nullptr;
			if (UKHCastSubsystem* CastSubsystem = GameInstance ? GameInstance->GetSubsystem<UKHCastSubsystem>() : nullptr)
			{
				CastSubsystem->ReloadCast();
			}
		}));

	UKHCastSubsystem* CastFromWorld(UWorld* World)
	{
		UGameInstance* GameInstance = World ? World->GetGameInstance() : nullptr;
		return GameInstance ? GameInstance->GetSubsystem<UKHCastSubsystem>() : nullptr;
	}

	FAutoConsoleCommandWithWorldAndArgs GSelectPlayerCommand(
		TEXT("KH.Player.Select"),
		TEXT("KH.Player.Select <id>: play as this character (must be selectable). No argument lists the choices."),
		FConsoleCommandWithWorldAndArgsDelegate::CreateLambda([](const TArray<FString>& Args, UWorld* World)
		{
			UKHCastSubsystem* CastSubsystem = CastFromWorld(World);
			if (!CastSubsystem) { return; }
			if (Args.Num() == 1 && CastSubsystem->SelectPlayerCharacter(FName(*Args[0].ToLower()))) { return; }
			FString Choices;
			for (const FKHCharacterSeed& C : CastSubsystem->GetSelectableCharacters()) { Choices += C.Id.ToString() + TEXT(" "); }
			UE_LOG(LogKnightHouse, Display, TEXT("Selectable: %s(current: %s)"), *Choices, *CastSubsystem->GetPlayerCharacterId().ToString());
		}));

	FAutoConsoleCommandWithWorld GResetPlayerCommand(
		TEXT("KH.Player.Reset"),
		TEXT("Forget the chosen player character; the picker shows again on the next start."),
		FConsoleCommandWithWorldDelegate::CreateLambda([](UWorld* World)
		{
			if (UKHCastSubsystem* CastSubsystem = CastFromWorld(World)) { CastSubsystem->ClearPlayerCharacter(); }
		}));
}

FString UKHCastSubsystem::GetCastSeedPath()
{
	// One copy of the cast for the game, the Consequence Director and the tools: <repo>/data/cast_seed.json,
	// beside the Unreal project. A packaged build has no repo around it and reads a copy in Content/Data.
	const FString Shared = FPaths::ConvertRelativePathToFull(
		FPaths::Combine(FPaths::ProjectDir(), TEXT(".."), TEXT("data"), TEXT("cast_seed.json")));
	if (FPaths::FileExists(Shared))
	{
		return Shared;
	}
	return FPaths::Combine(FPaths::ProjectContentDir(), TEXT("Data"), TEXT("cast_seed.json"));
}

void UKHCastSubsystem::Initialize(FSubsystemCollectionBase& Collection)
{
	Super::Initialize(Collection);
	ReloadCast();
}

bool UKHCastSubsystem::ReloadCast()
{
	const FString Path = GetCastSeedPath();
	FString Text;
	if (!FFileHelper::LoadFileToString(Text, *Path))
	{
		UE_LOG(LogKnightHouse, Error, TEXT("Cast: cannot read %s"), *Path);
		return false;
	}

	TSharedPtr<FJsonObject> Root;
	const TSharedRef<TJsonReader<>> Reader = TJsonReaderFactory<>::Create(Text);
	if (!FJsonSerializer::Deserialize(Reader, Root) || !Root.IsValid())
	{
		UE_LOG(LogKnightHouse, Error, TEXT("Cast: %s is not valid JSON (%s)"), *Path, *Reader->GetErrorMessage());
		return false;
	}

	const TArray<TSharedPtr<FJsonValue>>* CharacterValues = nullptr;
	if (!Root->TryGetArrayField(TEXT("characters"), CharacterValues))
	{
		UE_LOG(LogKnightHouse, Error, TEXT("Cast: %s has no characters[] array"), *Path);
		return false;
	}

	TArray<FKHCharacterSeed> Loaded;
	TMap<FName, int32> Index;
	for (const TSharedPtr<FJsonValue>& Value : *CharacterValues)
	{
		const TSharedPtr<FJsonObject>* Obj = nullptr;
		FKHCharacterSeed Seed;
		if (!Value.IsValid() || !Value->TryGetObject(Obj) || !ParseCharacter(*Obj, Seed))
		{
			UE_LOG(LogKnightHouse, Warning, TEXT("Cast: skipped a character entry with no id or name"));
			continue;
		}
		if (Index.Contains(Seed.Id))
		{
			UE_LOG(LogKnightHouse, Error, TEXT("Cast: duplicate id '%s'; keeping the first"), *Seed.Id.ToString());
			continue;
		}
		Index.Add(Seed.Id, Loaded.Num());
		Loaded.Add(MoveTemp(Seed));
	}
	if (Loaded.IsEmpty())
	{
		UE_LOG(LogKnightHouse, Error, TEXT("Cast: no usable characters in %s"), *Path);
		return false;
	}

	Characters = MoveTemp(Loaded);
	IndexById = MoveTemp(Index);
	PinnedPlayerCharacterId = NameField(Root, TEXT("playerCharacterId"));

	// playerSelection.eligible: "residents" (default) | "all_humans" | [ids]
	SelectableMode = KHSelectResidents;
	SelectableIds.Reset();
	const TSharedPtr<FJsonObject>* Selection = nullptr;
	if (Root->TryGetObjectField(TEXT("playerSelection"), Selection))
	{
		const TArray<TSharedPtr<FJsonValue>>* Ids = nullptr;
		FString Mode;
		if ((*Selection)->TryGetArrayField(TEXT("eligible"), Ids))
		{
			SelectableMode = KHSelectList;
			for (const TSharedPtr<FJsonValue>& Value : *Ids)
			{
				FString Id;
				if (Value.IsValid() && Value->TryGetString(Id)) { SelectableIds.Add(FName(*Id)); }
			}
		}
		else if ((*Selection)->TryGetStringField(TEXT("eligible"), Mode) && Mode == KHSelectAllHumans.ToString())
		{
			SelectableMode = KHSelectAllHumans;
		}
	}

	HouseOwnerId = NAME_None;
	HousePetId = NAME_None;
	const TSharedPtr<FJsonObject>* House = nullptr;
	if (Root->TryGetObjectField(TEXT("house"), House))
	{
		HouseOwnerId = NameField(*House, TEXT("ownerId"));
		HousePetId = NameField(*House, TEXT("petId"));
	}

	ResolvePlayerCharacter();
	UE_LOG(LogKnightHouse, Log, TEXT("Cast: loaded %d characters (owner %s, pet %s)"), Characters.Num(), *HouseOwnerId.ToString(), *HousePetId.ToString());
	return true;
}

bool UKHCastSubsystem::GetCharacter(FName Id, FKHCharacterSeed& OutCharacter) const
{
	if (const int32* Index = IndexById.Find(Id))
	{
		OutCharacter = Characters[*Index];
		return true;
	}
	return false;
}

TArray<FKHCharacterSeed> UKHCastSubsystem::GetResidents() const
{
	TArray<FKHCharacterSeed> Result = Characters.FilterByPredicate([](const FKHCharacterSeed& C) { return C.bIsResident && C.BedroomNumber > 0; });
	Result.Sort([](const FKHCharacterSeed& A, const FKHCharacterSeed& B) { return A.BedroomNumber < B.BedroomNumber; });
	return Result;
}

TArray<FKHCharacterSeed> UKHCastSubsystem::GetGroupMembers(FName Group) const
{
	return Characters.FilterByPredicate([Group](const FKHCharacterSeed& C) { return C.Group == Group; });
}

TArray<FName> UKHCastSubsystem::GetAllies(FName Id) const
{
	TArray<FName> Result;
	if (const int32* Index = IndexById.Find(Id))
	{
		for (const FKHCharacterLink& Link : Characters[*Index].FamilyLinks)
		{
			if (Link.bAlliance) { Result.Add(Link.Id); }
		}
	}
	return Result;
}

FName UKHCastSubsystem::GetPartner(FName Id) const
{
	if (const int32* Index = IndexById.Find(Id))
	{
		for (const FKHCharacterLink& Link : Characters[*Index].RelationshipLinks)
		{
			if (Link.Relation == TEXT("partner")) { return Link.Id; }
		}
	}
	return NAME_None;
}

bool UKHCastSubsystem::IsSelectable(FName Id) const
{
	const int32* Index = IndexById.Find(Id);
	if (!Index || Characters[*Index].Rig == KHDogRig)
	{
		return false; // unknown id, or Grizzly
	}
	if (SelectableMode == KHSelectAllHumans) { return true; }
	if (SelectableMode == KHSelectList) { return SelectableIds.Contains(Id); }
	return Characters[*Index].bIsResident;
}

TArray<FKHCharacterSeed> UKHCastSubsystem::GetSelectableCharacters() const
{
	return Characters.FilterByPredicate([this](const FKHCharacterSeed& C) { return IsSelectable(C.Id); });
}

void UKHCastSubsystem::ResolvePlayerCharacter()
{
	// Order: an id pinned in cast_seed.json, else the saved choice, else nobody (show the picker).
	FName Resolved = NAME_None;
	if (IsSelectable(PinnedPlayerCharacterId))
	{
		Resolved = PinnedPlayerCharacterId;
	}
	else
	{
		if (!PinnedPlayerCharacterId.IsNone())
		{
			UE_LOG(LogKnightHouse, Warning, TEXT("Cast: playerCharacterId '%s' is not selectable; ignoring it"), *PinnedPlayerCharacterId.ToString());
		}
		if (const UKHProfileSave* Save = Cast<UKHProfileSave>(UGameplayStatics::LoadGameFromSlot(KHProfileSlot, 0)))
		{
			if (IsSelectable(Save->PlayerCharacterId)) { Resolved = Save->PlayerCharacterId; }
		}
	}
	if (Resolved != PlayerCharacterId)
	{
		PlayerCharacterId = Resolved;
		OnPlayerCharacterChanged.Broadcast(PlayerCharacterId);
	}
}

bool UKHCastSubsystem::SelectPlayerCharacter(FName Id)
{
	if (!IsSelectable(Id))
	{
		UE_LOG(LogKnightHouse, Warning, TEXT("Cast: '%s' cannot be selected as the player character"), *Id.ToString());
		return false;
	}
	UKHProfileSave* Save = Cast<UKHProfileSave>(UGameplayStatics::CreateSaveGameObject(UKHProfileSave::StaticClass()));
	Save->PlayerCharacterId = Id;
	if (!UGameplayStatics::SaveGameToSlot(Save, KHProfileSlot, 0))
	{
		UE_LOG(LogKnightHouse, Warning, TEXT("Cast: could not write the profile save; the choice lasts for this session only"));
	}
	PlayerCharacterId = Id;
	UE_LOG(LogKnightHouse, Log, TEXT("Cast: playing as %s"), *Id.ToString());
	OnPlayerCharacterChanged.Broadcast(PlayerCharacterId);
	return true;
}

void UKHCastSubsystem::ClearPlayerCharacter()
{
	UGameplayStatics::DeleteGameInSlot(KHProfileSlot, 0);
	if (!PlayerCharacterId.IsNone())
	{
		PlayerCharacterId = NAME_None;
		OnPlayerCharacterChanged.Broadcast(PlayerCharacterId);
	}
}
