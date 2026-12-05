#pragma once

#include "CoreMinimal.h"
#include "Subsystems/GameInstanceSubsystem.h"
#include "KHCastTypes.h"
#include "KHCastSubsystem.generated.h"

/**
 * Loads Content/Data/cast_seed.json at startup. The file is plain JSON on purpose: personalities,
 * bedroom assignments and lore can be edited and reloaded (console: KH.Cast.Reload) with no C++
 * rebuild. The Node sidecars read the same file.
 */
UCLASS()
class KNIGHTHOUSEUE5_API UKHCastSubsystem : public UGameInstanceSubsystem
{
	GENERATED_BODY()

public:
	virtual void Initialize(FSubsystemCollectionBase& Collection) override;

	/** Re-reads cast_seed.json. Returns false (and keeps the previous cast) if the file is invalid. */
	UFUNCTION(BlueprintCallable, Category = "Knight House|Cast")
	bool ReloadCast();

	UFUNCTION(BlueprintPure, Category = "Knight House|Cast")
	bool GetCharacter(FName Id, FKHCharacterSeed& OutCharacter) const;

	UFUNCTION(BlueprintPure, Category = "Knight House|Cast")
	const TArray<FKHCharacterSeed>& GetAllCharacters() const { return Characters; }

	/** The six human residents, ordered by bedroom number. */
	UFUNCTION(BlueprintPure, Category = "Knight House|Cast")
	TArray<FKHCharacterSeed> GetResidents() const;

	UFUNCTION(BlueprintPure, Category = "Knight House|Cast")
	TArray<FKHCharacterSeed> GetGroupMembers(FName Group) const;

	/** Family members flagged as allies of Id (sibling loyalty). */
	UFUNCTION(BlueprintPure, Category = "Knight House|Cast")
	TArray<FName> GetAllies(FName Id) const;

	/** NAME_None until playerCharacterId is filled in. */
	UFUNCTION(BlueprintPure, Category = "Knight House|Cast")
	FName GetPlayerCharacterId() const { return PlayerCharacterId; }

	UFUNCTION(BlueprintPure, Category = "Knight House|Cast")
	FName GetHouseOwnerId() const { return HouseOwnerId; }

	UFUNCTION(BlueprintPure, Category = "Knight House|Cast")
	FName GetHousePetId() const { return HousePetId; }

	static FString GetCastSeedPath();

private:
	UPROPERTY()
	TArray<FKHCharacterSeed> Characters;

	TMap<FName, int32> IndexById;
	FName PlayerCharacterId;
	FName HouseOwnerId;
	FName HousePetId;
};
