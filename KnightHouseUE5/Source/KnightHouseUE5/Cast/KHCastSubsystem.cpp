#include "KHCastSubsystem.h"

#include "KnightHouseUE5.h"
#include "Dom/JsonObject.h"
#include "Engine/Engine.h"
#include "Engine/GameInstance.h"
#include "Engine/World.h"
#include "HAL/IConsoleManager.h"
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

		const TArray<TSharedPtr<FJsonValue>>* Array = nullptr;
		if (Obj->TryGetArrayField(TEXT("familyLinks"), Array))
		{
			for (const TSharedPtr<FJsonValue>& Value : *Array)
			{
				const TSharedPtr<FJsonObject>* LinkObj = nullptr;
				if (Value.IsValid() && Value->TryGetObject(LinkObj))
				{
					FKHFamilyLink Link;
					Link.Id = NameField(*LinkObj, TEXT("id"));
					Link.Relation = StringField(*LinkObj, TEXT("relation"));
					(*LinkObj)->TryGetBoolField(TEXT("alliance"), Link.bAlliance);
					if (!Link.Id.IsNone()) { Out.FamilyLinks.Add(MoveTemp(Link)); }
				}
			}
		}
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
		TEXT("Re-read Content/Data/cast_seed.json without restarting."),
		FConsoleCommandWithWorldDelegate::CreateLambda([](UWorld* World)
		{
			UGameInstance* GameInstance = World ? World->GetGameInstance() : nullptr;
			if (UKHCastSubsystem* Cast = GameInstance ? GameInstance->GetSubsystem<UKHCastSubsystem>() : nullptr)
			{
				Cast->ReloadCast();
			}
		}));
}

FString UKHCastSubsystem::GetCastSeedPath()
{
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
	PlayerCharacterId = NameField(Root, TEXT("playerCharacterId"));

	HouseOwnerId = NAME_None;
	HousePetId = NAME_None;
	const TSharedPtr<FJsonObject>* House = nullptr;
	if (Root->TryGetObjectField(TEXT("house"), House))
	{
		HouseOwnerId = NameField(*House, TEXT("ownerId"));
		HousePetId = NameField(*House, TEXT("petId"));
	}

	if (PlayerCharacterId.IsNone())
	{
		UE_LOG(LogKnightHouse, Warning, TEXT("Cast: playerCharacterId is not set in cast_seed.json yet"));
	}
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
		for (const FKHFamilyLink& Link : Characters[*Index].FamilyLinks)
		{
			if (Link.bAlliance) { Result.Add(Link.Id); }
		}
	}
	return Result;
}
